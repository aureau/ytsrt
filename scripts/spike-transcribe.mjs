#!/usr/bin/env node
/**
 * Terminal spike: send a short audio file to the local worker and write an SRT.
 *
 * Usage:
 *   npm run spike
 *   npm run spike -- fixtures/sample-short.wav
 *   npm run spike -- fixtures/sample-short.wav --json
 */

import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKER_DIR = join(ROOT, "apps/worker");
const DEFAULT_AUDIO = join(ROOT, "fixtures/sample-short.wav");
const PORT = Number(process.env.SPIKE_PORT ?? 8787);
const BASE_URL = `http://127.0.0.1:${PORT}`;

function usage() {
  console.log(`usage: npm run spike -- [audio-file] [--json]

posts audio to POST /spike/transcribe on the local worker (wrangler --remote)
and writes <audio>.srt next to the input file.
`);
}

function parseArgs(argv) {
  const flags = new Set(argv.filter((arg) => arg.startsWith("-")));
  const positional = argv.filter((arg) => !arg.startsWith("-"));
  return {
    help: flags.has("-h") || flags.has("--help"),
    json: flags.has("--json"),
    audioPath: resolve(positional[0] ?? DEFAULT_AUDIO),
  };
}

async function waitForHealth(timeoutMs = 90_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE_URL}/health`);
      if (response.ok) return;
    } catch {
      // worker still booting
    }
    await sleep(500);
  }
  throw new Error(`worker did not become healthy at ${BASE_URL}/health`);
}

function startWorker() {
  const child = spawn(
    "npx",
    ["wrangler", "dev", "--ip", "127.0.0.1", "--port", String(PORT)],
    {
      cwd: WORKER_DIR,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  const logPath = join(ROOT, "scripts/.spike-wrangler.log");
  const logStream = createWriteStream(logPath, { flags: "w" });
  child.stdout.pipe(logStream);
  child.stderr.pipe(logStream);

  child.on("error", (error) => {
    console.error("failed to start wrangler:", error);
  });

  return { child, logPath };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    process.exit(0);
  }

  await access(args.audioPath);
  await mkdir(join(ROOT, "scripts"), { recursive: true });

  console.log(`audio: ${args.audioPath}`);
  console.log(`starting worker on ${BASE_URL} (Workers AI remote; D1/R2/Queues local)...`);

  const { child, logPath } = startWorker();
  let exitCode = 1;

  const shutdown = () => {
    if (!child.killed) {
      child.kill("SIGTERM");
    }
  };

  process.on("SIGINT", () => {
    shutdown();
    process.exit(130);
  });

  try {
    await waitForHealth();
    console.log("worker ready; transcribing...");

    const audio = await readFile(args.audioPath);
    const contentType =
      extname(args.audioPath).toLowerCase() === ".mp3" ? "audio/mpeg" : "audio/wav";
    const url = `${BASE_URL}/spike/transcribe${args.json ? "?format=json" : ""}`;

    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": contentType },
      body: audio,
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`transcription failed (${response.status}): ${text}`);
    }

    if (args.json) {
      const outPath = args.audioPath.replace(/\.[^.]+$/, "") + ".spike.json";
      await writeFile(outPath, text);
      console.log(`wrote ${outPath}`);
      const parsed = JSON.parse(text);
      console.log("--- srt ---");
      console.log(parsed.srt);
    } else {
      const outPath = args.audioPath.replace(/\.[^.]+$/, "") + ".srt";
      await writeFile(outPath, text.endsWith("\n") ? text : `${text}\n`);
      console.log(`wrote ${outPath}`);
      console.log("--- srt ---");
      console.log(text.trimEnd());
    }

    exitCode = 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    console.error(`wrangler log: ${logPath}`);
    exitCode = 1;
  } finally {
    shutdown();
    await sleep(300);
    process.exit(exitCode);
  }
}

main();

#!/usr/bin/env node
/**
 * Create remote D1 / R2 / Queue resources and patch wrangler.jsonc with the D1 id.
 *
 * Usage (from repo root):
 *   npm run setup:cf -w @youtube-srt/worker
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(SCRIPT_DIR);
const WRANGLER = join(ROOT, "wrangler.jsonc");

function run(args) {
  const result = spawnSync("npx", ["wrangler", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const out = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  console.log(out.trimEnd());
  if (result.status !== 0) {
    throw new Error(`wrangler ${args.join(" ")} failed`);
  }
  return out;
}

function extractDatabaseId(output) {
  const match = output.match(/database_id\s*=\s*"([^"]+)"/i) || output.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  if (!match) {
    throw new Error("could not parse D1 database_id from wrangler output");
  }
  return match[1] ?? match[0];
}

async function main() {
  let databaseId;
  try {
    const created = run(["d1", "create", "youtube-srt-jobs"]);
    databaseId = extractDatabaseId(created);
  } catch (error) {
    console.warn("d1 create failed (maybe exists); listing…");
    const listed = run(["d1", "list"]);
    const line = listed
      .split("\n")
      .find((row) => row.includes("youtube-srt-jobs"));
    if (!line) throw error;
    databaseId = extractDatabaseId(line);
  }

  try {
    run(["r2", "bucket", "create", "youtube-srt-media"]);
  } catch {
    console.warn("r2 bucket may already exist; continuing");
  }

  try {
    run(["queues", "create", "youtube-srt-jobs"]);
  } catch {
    console.warn("queue may already exist; continuing");
  }

  let config = await readFile(WRANGLER, "utf8");
  config = config.replace(
    /"database_id":\s*"[^"]+"/,
    `"database_id": "${databaseId}"`,
  );
  await writeFile(WRANGLER, config);
  console.log(`patched wrangler.jsonc database_id=${databaseId}`);

  run(["d1", "migrations", "apply", "youtube-srt-jobs", "--local"]);
  try {
    run(["d1", "migrations", "apply", "youtube-srt-jobs", "--remote"]);
  } catch {
    console.warn("remote migration skipped/failed; local is enough for wrangler dev");
  }

  console.log("setup:cf done");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

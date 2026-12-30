#!/usr/bin/env node
/**
 * Deploy the worker, then confirm GET /health shows the expected version + features.
 *
 * Usage: node scripts/deploy-verify.mjs
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const envSrc = readFileSync(join(root, "../src/env.ts"), "utf8");
const versionMatch = envSrc.match(/export const WORKER_VERSION = "([^"]+)"/);
const featuresMatch = envSrc.match(/export const WORKER_FEATURES = \[([\s\S]*?)\] as const/);

if (!versionMatch || !featuresMatch) {
  console.error("could not parse WORKER_VERSION / WORKER_FEATURES from src/env.ts");
  process.exit(1);
}

const expectedVersion = versionMatch[1];
const expectedFeatures = [...featuresMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);

const wranglerConfig = readFileSync(join(root, "../wrangler.jsonc"), "utf8");
const baseMatch = wranglerConfig.match(/"PUBLIC_BASE_URL":\s*"([^"]+)"/);
const baseUrl = (baseMatch?.[1] ?? "https://youtube-srt-worker.peers.workers.dev").replace(/\/$/, "");

console.log(`deploying worker… expected version=${expectedVersion}`);
execSync("npx wrangler deploy", { cwd: join(root, ".."), stdio: "inherit" });

const healthUrl = `${baseUrl}/health`;
console.log(`verifying ${healthUrl}`);

let health;
for (let attempt = 1; attempt <= 8; attempt += 1) {
  const res = await fetch(healthUrl, {
    headers: { "cache-control": "no-cache", pragma: "no-cache" },
  });
  health = await res.json();
  const headerVersion = res.headers.get("x-youtube-srt-version");
  console.log(
    `attempt ${attempt}: http=${res.status} body.version=${health.version} header=${headerVersion}`,
  );
  if (health.version === expectedVersion && headerVersion === expectedVersion) {
    break;
  }
  await new Promise((r) => setTimeout(r, 1500));
}

const features = Array.isArray(health?.features) ? health.features : [];
const missing = expectedFeatures.filter((f) => !features.includes(f));

if (health?.version !== expectedVersion) {
  console.error(
    `FAIL: health.version=${JSON.stringify(health?.version)} expected=${expectedVersion}. Deploy did not stick.`,
  );
  process.exit(1);
}
if (missing.length) {
  console.error(`FAIL: missing features ${missing.join(", ")}`);
  process.exit(1);
}

console.log("OK — deployed worker matches local signifiers:");
console.log(JSON.stringify({ version: health.version, features: health.features }, null, 2));

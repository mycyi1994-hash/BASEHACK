#!/usr/bin/env node
/**
 * `hardhat run` takes no script arguments, so the deploy and rehearsal npm scripts go through this:
 *
 *   node scripts/run.mjs <script.ts> [--network <name>] [--chain-id <id>] [flags...]
 *
 * Flags become GRABIT_* environment variables the script reads (--yes → GRABIT_YES=1,
 * --wait-for-record=20 → GRABIT_WAIT_FOR_RECORD=20, --publish-first-record, --no-verify, ...), then
 * it runs `hardhat run scripts/<script.ts>` with the same terminal, so a typed confirmation works.
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [script, ...rest] = process.argv.slice(2);
if (!script) {
  console.error("usage: node scripts/run.mjs <script.ts> [--network <name>] [--chain-id <id>] [--flag[=value] ...]");
  process.exit(64);
}
const env = { ...process.env };
const hardhat = ["hardhat", "run", join("scripts", script)];
for (let index = 0; index < rest.length; index += 1) {
  const arg = rest[index];
  if (arg === "--network") hardhat.push("--network", rest[++index]);
  else if (arg === "--chain-id") env.HARDHAT_CHAIN_ID = rest[++index];
  else if (arg.startsWith("--")) {
    const [name, value] = arg.slice(2).split("=");
    env[`GRABIT_${name.replace(/-/g, "_").toUpperCase()}`] = value ?? "1";
  } else {
    console.error(`unknown argument ${arg}`);
    process.exit(64);
  }
}
const result = spawnSync("npx", hardhat, { cwd: join(here, ".."), env, stdio: "inherit" });
process.exit(result.status ?? 1);

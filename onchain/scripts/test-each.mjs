#!/usr/bin/env node
/**
 * The contract tests, one test file a process: `npm test` in onchain/, and what CI runs.
 *
 * Hardhat keeps what a process executed (every call's trace, every block) until the process ends,
 * so memory adds up across test files: all of them in one process (`npx hardhat test`, which still
 * works) peaked at 7.4 GB on 29 Nov 2026, while no single file needs more than 3.7 GB
 * (GrabitSessionGuard's hour-by-hour comparison; the v4 hook's long random run 3.3 GB). Run apart,
 * the suite fits a CI runner with room to spare, and a file that only passes after another one
 * (shared pins, shared chain state) fails here instead of hiding.
 *
 * Compiles once, then runs every onchain/test/*.test.ts (or the files given) with --no-compile and
 * stops with exit code 1 if any failed, after running them all.
 */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const onchain = join(dirname(fileURLToPath(import.meta.url)), "..");
const hardhat = join(onchain, "node_modules", ".bin", "hardhat");
const run = args => spawnSync(hardhat, args, { cwd: onchain, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

const compiled = run(["compile"]);
process.stdout.write(compiled.stdout ?? "");
if (compiled.status !== 0) process.exit(compiled.status ?? 1);

const files = process.argv.length > 2 ? process.argv.slice(2) : readdirSync(join(onchain, "test")).filter(name => name.endsWith(".test.ts")).sort().map(name => `test/${name}`);
let passing = 0;
const failed = [];
for (const file of files) {
  const result = run(["test", "--no-compile", file]);
  process.stdout.write(result.stdout ?? "");
  passing += Number(/(\d+) passing/.exec(result.stdout ?? "")?.[1] ?? 0);
  if (result.status !== 0) failed.push(`${file} (${result.signal ?? `exit ${result.status}`})`);
}
console.log(`\n${files.length} test files, ${passing} passing${failed.length ? `; FAILED: ${failed.join(", ")}` : ", 0 failing"}`);
process.exit(failed.length ? 1 : 0);

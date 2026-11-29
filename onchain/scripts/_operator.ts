/**
 * What the deploy scripts share with the operator at the terminal: keys read from the environment
 * only (never printed), a typed confirmation, and the keeper Worker's addresses written from the
 * record.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { createInterface } from "node:readline/promises";
import { getAddress, isAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const KEY = /^0x[0-9a-fA-F]{64}$/;

/** The address of the private key in env `name`, or null when unset; throws on a malformed value (without echoing it). */
export function addressOfKey(name: string): Address | null {
  const value = process.env[name];
  if (!value) return null;
  if (!KEY.test(value)) throw new Error(`${name} is set but is not a 0x-prefixed 32-byte hex private key.`);
  return privateKeyToAccount(value as `0x${string}`).address;
}

/** The address in env `name` (checksummed), or null when unset. */
export function addressFromEnv(name: string): Address | null {
  const value = process.env[name];
  if (!value) return null;
  if (!isAddress(value)) throw new Error(`${name} is not an address.`);
  return getAddress(value);
}

/** Whether a GRABIT_* flag from scripts/run.mjs is on. */
export const flag = (name: string) => ["1", "true", "yes"].includes((process.env[`GRABIT_${name}`] ?? "").toLowerCase());

/** Asks the operator to type `phrase`; skipped with --yes. Refuses without a terminal. */
export async function confirmTyped(phrase: string, what: string): Promise<void> {
  if (flag("YES")) {
    console.log(`--yes given: proceeding to ${what} without a typed confirmation.`);
    return;
  }
  if (!process.stdin.isTTY) throw new Error(`No terminal to confirm on. Rerun with --yes to ${what} without a typed confirmation.`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`\nType "${phrase}" to ${what}, anything else to stop: `)).trim();
    if (answer !== phrase) throw new Error("Not confirmed; nothing was sent.");
  } finally {
    rl.close();
  }
}

export const KEEPER_CONFIG_PATH = join(__dirname, "..", "..", "relayer", "wrangler.keeper.jsonc");

/** Writes the keeper Worker's contract addresses into relayer/wrangler.keeper.jsonc, keeping its comments. */
export function writeKeeperVars(values: { ARBITRAGE_ADDRESS: string; DOLLAR_ADDRESS: string; V4_HOOK_ADDRESS: string; RANGE_ARBITRAGE_ADDRESS: string }, path = KEEPER_CONFIG_PATH): string {
  let text = readFileSync(path, "utf8");
  for (const [name, value] of Object.entries(values)) {
    const pattern = new RegExp(`("${name}"\\s*:\\s*)"[^"]*"`);
    if (!pattern.test(text)) throw new Error(`${path} has no "${name}" var to set.`);
    text = text.replace(pattern, `$1"${value.toLowerCase()}"`);
  }
  writeFileSync(path, text);
  return path;
}

/**
 * Moves a deployment record aside for a fresh deploy (`--fresh`): `<dir>/<name>.json` becomes
 * `<dir>/archive/<name>-<UTC timestamp>.json`. The archive keeps every address and transaction of
 * the superseded stack; nothing is deleted, and an archived file is never overwritten.
 */
export function archiveRecord(path: string, now: Date = new Date()): string {
  const directory = join(dirname(path), "archive");
  mkdirSync(directory, { recursive: true });
  const stamp = now.toISOString().replace(/\.\d+Z$/, "Z").replace(/:/g, "-");
  const name = basename(path, ".json");
  let archived = join(directory, `${name}-${stamp}.json`);
  for (let copy = 2; existsSync(archived); copy += 1) archived = join(directory, `${name}-${stamp}-${copy}.json`);
  renameSync(path, archived);
  return archived;
}

const CONTRACTS_DIR = join(__dirname, "..", "..", "contracts");

/** SHA-256 over every Solidity source under contracts/ (path and content, in path order). */
export function contractsHash(directory: string = CONTRACTS_DIR): string {
  const files: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".sol")) files.push(path);
    }
  };
  walk(directory);
  const hash = createHash("sha256");
  for (const path of files.sort()) hash.update(`${relative(directory, path)}\0`).update(readFileSync(path)).update("\0");
  return `0x${hash.digest("hex")}`;
}

/**
 * Whether the contract sources differ now from the ones a deployment record was started with: by the
 * record's own hash of them when it carries one, otherwise by asking git whether contracts/ differs
 * from the record's commit (true when a file changed, when the commit is not in this repository, or
 * when git cannot say). Resuming a record across such a change would finish a stack from two sources.
 */
export function contractsChangedSince(source: { commit?: string; contracts?: string } | undefined, directory: string = CONTRACTS_DIR): boolean {
  if (source?.contracts) return source.contracts !== contractsHash(directory);
  const commit = source?.commit;
  if (!commit || !/^[0-9a-f]{7,40}$/.test(commit)) return true;
  try {
    execFileSync("git", ["diff", "--quiet", commit, "--", "."], { cwd: directory, stdio: "ignore" });
    return false;
  } catch {
    return true;
  }
}

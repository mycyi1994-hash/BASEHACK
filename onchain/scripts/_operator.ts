/**
 * What the deploy scripts share with the operator at the terminal: keys read from the environment
 * only (never printed), a typed confirmation, and the keeper Worker's addresses written from the
 * record.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

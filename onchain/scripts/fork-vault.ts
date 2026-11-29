/**
 * In-kind creation and redemption against the real Coinbase tokenized stocks: where the run is.
 *
 * It is not a Hardhat fork. The c-tokens are B20 tokens, which Base implements as native precompiles:
 * `eth_getCode` answers the single byte 0xef and the behaviour lives in the Base node, not in EVM
 * bytecode. Hardhat's EVM has no B20 implementation, so on a Hardhat fork every call to a c-token
 * fails (checked 28 Nov 2026: `decimals()`, `balanceOf()` and an impersonated `transfer()` all
 * error), and replacing the tokens' code would no longer test the real tokens.
 *
 * The public Base node can simulate them. `npm run simulate:vault` at the repository root runs the
 * whole path with `eth_simulateV1` against https://mainnet.base.org, sending nothing: it deploys this
 * vault by its constructor, buys the seven real c-tokens on their Aerodrome pools through the real
 * router, creates shares in kind and redeems them, then repeats the creation across a multiplier
 * change and with the vault on the tokens' transfer blocklist (scripts/vault-simulate.mjs,
 * lib/vault/simulate.ts). The answers are recorded in
 * fixtures/base-tokenized-stocks/vault-simulation.json and re-read by tests/vault-simulation.test.mjs.
 *
 * This script reads that record and says whether it is of the vault as Hardhat builds it now. It
 * reads no network and no key. Run: npm run fork:vault
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import hre from "hardhat";
import { formatUnits } from "viem";

type Leg = { symbol: string; bought: string; delivered: string; holderReceived: string; accountReceived: string; dust: string };
type Check = { name: string; pass: boolean };
type Record = {
  recordedAt: string;
  block: { number: number; time: string };
  compiled: { compiler: string };
  budgetMicros: string;
  input: { creationCode: string; shares: string; moved: string };
  report: { main: { legs: Leg[]; checks: Check[] }; multiplier: { checks: Check[] }; blocklist: { checks: Check[] } };
};

const FIXTURE = path.join(__dirname, "..", "..", "fixtures", "base-tokenized-stocks", "vault-simulation.json");
const tokens = (amount: string) => Number(formatUnits(BigInt(amount), 8)).toFixed(8);

async function main() {
  const record = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record;
  const artifact = await hre.artifacts.readArtifact("GrabitBasketVault");
  const current = artifact.bytecode === record.input.creationCode;
  const { main: run, multiplier, blocklist } = record.report;
  const checks = [...run.checks, ...multiplier.checks, ...blocklist.checks];

  console.log("A Hardhat fork cannot execute the c-tokens (B20 precompiles), so the in-kind run against the real tokens is a simulation on the live Base node:");
  console.log("  npm run simulate:vault      (at the repository root; eth_simulateV1 on https://mainnet.base.org, nothing sent)\n");
  console.log(`Recorded run: Base mainnet block ${record.block.number} (${record.block.time}), recorded ${record.recordedAt}, solc ${record.compiled.compiler}.`);
  console.log(`  $${formatUnits(BigInt(record.budgetMicros), 6)} of simulated USDC bought the seven c-tokens; ${formatUnits(BigInt(record.input.shares), 6)} shares were created in kind,`);
  console.log(`  ${formatUnits(BigInt(record.input.moved), 6)} redeemed by a second account and the rest by the first:`);
  for (const leg of run.legs) {
    console.log(`  ${leg.symbol.padEnd(7)} bought ${tokens(leg.bought)}, delivered ${tokens(leg.delivered)}, returned ${tokens((BigInt(leg.holderReceived) + BigInt(leg.accountReceived)).toString())}, ${leg.dust} base units left in the vault`);
  }
  console.log(`  ${checks.filter(check => check.pass).length} of ${checks.length} checks passed (main path, multiplier change, transfer blocklist).\n`);
  if (current) {
    console.log("The recorded run is of the vault as Hardhat builds it now: the simulated creation bytecode equals the current artifact's.");
  } else {
    console.log("The vault has changed since that run: the current artifact's bytecode differs from the one simulated. Run `npm run simulate:vault` at the repository root to record it again.");
    process.exitCode = 2;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

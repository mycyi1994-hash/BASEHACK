/**
 * Verifies every contract of a deployment record on Basescan through hardhat-verify (the Etherscan
 * v2 API; ETHERSCAN_API_KEY in onchain/.env, one key for Base and Base Sepolia). The deploy scripts
 * run the same step at their end when the key is set; this reruns it alone, for example after a
 * Basescan outage. Without a key use `npm run verify:export` and the manual upload.
 *
 * Run: npm run verify:sepolia or npm run verify:mainnet
 */
import hre from "hardhat";
import { readFileSync } from "node:fs";
import { MAINNET_RECORD_PATH, SEPOLIA_RECORD_PATH } from "./_pins";
import { verifyOnExplorer } from "./_verify";

async function main() {
  const mainnet = hre.network.name === "base";
  if (!mainnet && hre.network.name !== "baseSepolia") throw new Error("Run with --network baseSepolia or --network base.");
  if (!process.env.ETHERSCAN_API_KEY) throw new Error("Set ETHERSCAN_API_KEY in onchain/.env (an Etherscan v2 key), or use `npm run verify:export` and the manual upload.");
  const record = JSON.parse(readFileSync(mainnet ? MAINNET_RECORD_PATH : SEPOLIA_RECORD_PATH, "utf8")) as { contracts: Record<string, { address: string; constructorArgs: unknown[] }> };
  const { verified, failed } = await verifyOnExplorer(hre, record.contracts);
  console.log(`\n${verified.length} verified, ${failed.length} failed${failed.length ? `: ${failed.join(", ")}` : ""}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

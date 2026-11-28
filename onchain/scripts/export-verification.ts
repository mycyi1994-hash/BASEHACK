/**
 * Writes everything the explorer's manual "Verify and publish" form asks for, so source verification
 * needs no explorer API key (scripts/_verify.ts). With `--network baseSepolia` it reads
 * deployments/base-sepolia.json, with `--network base` deployments/base-mainnet.json.
 *
 * For each deployed contract, in deployments/verification/<network>/:
 *   <Contract>.standard-input.json   the exact solc Standard JSON input
 *   <Contract>.txt                   address, compiler version, contract name,
 *                                    ABI-encoded constructor arguments
 *
 * Run: npm run verify:export (Base Sepolia) or npm run verify:export:mainnet
 */
import hre from "hardhat";
import { readFileSync } from "node:fs";
import { BASE_MAINNET, RAILS } from "./_deployment";
import { MAINNET_RECORD_PATH, SEPOLIA_RECORD_PATH } from "./_pins";
import { exportVerification } from "./_verify";

async function main() {
  const mainnet = hre.network.name === "base";
  if (!mainnet && hre.network.name !== "baseSepolia") throw new Error("Run with --network baseSepolia or --network base.");
  const path = mainnet ? MAINNET_RECORD_PATH : SEPOLIA_RECORD_PATH;
  const record = JSON.parse(readFileSync(path, "utf8")) as { contracts: Record<string, { address: string; constructorArgs: unknown[] }> };
  const target = mainnet
    ? { key: "base-mainnet", name: BASE_MAINNET.name, chainId: BASE_MAINNET.chainId, explorer: BASE_MAINNET.explorer }
    : { key: RAILS.baseSepolia.key, name: RAILS.baseSepolia.name, chainId: RAILS.baseSepolia.chainId, explorer: RAILS.baseSepolia.explorer };
  const outDir = await exportVerification(hre, record.contracts, target);
  console.log(`\nwrote ${outDir}`);
  console.log("Upload <Contract>.standard-input.json with \"Standard JSON input\" on the explorer's verify page,");
  console.log("then paste the constructor args from <Contract>.txt.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

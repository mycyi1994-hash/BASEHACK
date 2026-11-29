/**
 * Deploys the NAV registry to the settlement rail (Base Sepolia), with the
 * publisher role on the relayer's hot key:
 *
 *   GrabitNavRegistry  administrator = ADMIN   (constructor)
 *                        publisher     = RELAYER (constructor)
 *
 * The relayer can publish NAV and rebalance records. Nothing else. The fund,
 * feed, pools and lending market are deployed after it (deploy-*.ts).
 *
 * Run: npm run deploy          (Base Sepolia)
 */
import hre from "hardhat";
import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { deploymentPath, railFor } from "./_deployment";

async function main() {
  const rail = railFor(hre.network.name);
  // `npm run deploy:sepolia` deploys the whole stack and resumes its own record; this single step
  // would start a new record over it.
  if (existsSync(deploymentPath(rail))) throw new Error(`${deploymentPath(rail)} exists. Use \`npm run deploy:sepolia\`, which resumes it; move the record aside to start a new stack.`);
  const clients = await hre.viem.getWalletClients();
  if (clients.length < 2) {
    throw new Error(
      "Two accounts required. Set ADMIN_PRIVATE_KEY and RELAYER_PRIVATE_KEY in onchain/.env — " +
        `got ${clients.length}.`,
    );
  }
  const [admin, relayer] = clients;
  const publicClient = await hre.viem.getPublicClient();

  const adminAddress = admin.account.address;
  const relayerAddress = relayer.account.address;
  if (adminAddress.toLowerCase() === relayerAddress.toLowerCase()) {
    throw new Error("ADMIN and RELAYER must be different keys — role separation is the security model.");
  }

  const adminBalance = await publicClient.getBalance({ address: adminAddress });
  if (adminBalance === 0n) {
    throw new Error(`Admin ${adminAddress} has no ${rail.name} ${rail.gasToken}. Fund it from the faucet first.`);
  }

  const chainId = await publicClient.getChainId();
  if (chainId !== rail.chainId) {
    throw new Error(`RPC reports chain ${chainId}, expected ${rail.name} (${rail.chainId}).`);
  }
  console.log(`network      ${rail.name} (chainId ${chainId})`);
  console.log(`admin        ${adminAddress}`);
  console.log(`relayer      ${relayerAddress}\n`);

  console.log("deploying GrabitNavRegistry...");
  const navRegistry = await hre.viem.deployContract(
    "GrabitNavRegistry",
    [adminAddress, relayerAddress],
    { client: { wallet: admin } },
  );
  console.log(`  ${navRegistry.address}`);

  // Verify the wiring landed rather than trusting the receipts. The public RPC
  // is load-balanced, so a read right after a receipt can land on a node that
  // has not seen that block yet: retry for a few seconds before failing.
  const checks: Array<[string, () => Promise<string>, string]> = [
    ["navRegistry.administrator", () => navRegistry.read.administrator(), adminAddress],
    ["navRegistry.publisher", () => navRegistry.read.publisher(), relayerAddress],
  ];
  for (const [label, read, expected] of checks) {
    let actual = await read();
    for (let attempt = 1; attempt < 10 && actual.toLowerCase() !== expected.toLowerCase(); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      actual = await read();
    }
    if (actual.toLowerCase() !== expected.toLowerCase()) {
      throw new Error(`role wiring failed: ${label} is ${actual}, expected ${expected}`);
    }
    console.log(`  ok  ${label} = ${actual}`);
  }

  const record = {
    chainId: rail.chainId,
    network: rail.key,
    explorer: rail.explorer,
    deployedAt: new Date().toISOString(),
    admin: adminAddress,
    relayer: relayerAddress,
    contracts: {
      GrabitNavRegistry: {
        address: navRegistry.address,
        constructorArgs: [adminAddress, relayerAddress],
      },
    },
  };

  const outFile = deploymentPath(rail);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, `${JSON.stringify(record, null, 2)}\n`);

  console.log(`\nwrote ${outFile}\n`);
  console.log("── next: verify the sources on the explorer ──────────────────");
  console.log(
    `npx hardhat verify --network ${hre.network.name} ${navRegistry.address} ` +
      `${adminAddress} ${relayerAddress}`,
  );
  console.log("\n── then: put these in the app's and the relayer's env ───────");
  console.log(`SETTLEMENT_CHAIN=${rail.key}`);
  console.log(`NAV_REGISTRY_ADDRESS=${navRegistry.address}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

/**
 * Deploys the MAG7 covered call desk on Base Sepolia, next to the fund that
 * `npm run deploy:fund` recorded:
 *
 *   GrabitCallDesk   fund      = GrabitBasketFund (MAG7); its dUSD and NAV registry come from the fund
 *                    strike    = 2% above the NAV the epoch starts at (STRIKE_BPS)
 *                    premium   = Black–Scholes on chain at 30% volatility and a 4% rate a year
 *
 * The terms are constructor arguments and nobody can change them afterwards: the desk has no owner,
 * administrator or pause. They match CALL_DESK_TERMS in lib/calls/desk.ts, which the page explains
 * while the desk is not deployed. The deployer gets no role; any wallet can start an epoch, settle
 * one and claim.
 *
 * Deploying needs the user's approval (AGENTS.md). After it, pin the address and the block in
 * lib/deployment.ts (`callDesk`, `blocks.callDesk`) from the record this script writes.
 *
 * Run: npm run deploy:call-desk
 */
import hre from "hardhat";
import { writeFileSync } from "node:fs";
import type { Abi, Address, Hex } from "viem";
import { deploymentPath, loadDeployment, railFor } from "./_deployment";

export const STRIKE_BPS = 200n;
export const VOLATILITY_WAD = 300_000_000_000_000_000n;
export const RATE_WAD = 40_000_000_000_000_000n;

// Not yet estimated on Base Sepolia: the Hardhat deployment used about 1.9M gas; the limit leaves headroom.
const DEPLOY_GAS = 2_600_000n;

async function main() {
  const rail = railFor(hre.network.name);
  if (rail.key !== "base-sepolia") throw new Error("The call desk is deployed on Base Sepolia only.");
  const deployment = loadDeployment(rail);
  const { GrabitDemoDollar: dollarRecord, GrabitBasketFund: fundRecord, GrabitCallDesk: existing } = deployment.contracts;
  if (!dollarRecord || !fundRecord) throw new Error("No fund is recorded. Run `npm run deploy:fund` first.");
  if (existing) throw new Error(`A call desk is already recorded at ${existing.address}. Remove it from the record to redeploy.`);
  const [deployer] = await hre.viem.getWalletClients();
  const publicClient = await hre.viem.getPublicClient();
  const from = deployer.account.address;
  const chainId = await publicClient.getChainId();
  if (chainId !== rail.chainId) throw new Error(`RPC reports chain ${chainId}, expected ${rail.name} (${rail.chainId}).`);
  if ((await publicClient.getBalance({ address: from })) === 0n) throw new Error(`${from} has no ${rail.gasToken}. Fund it from the faucet first.`);

  const fundAddress = fundRecord.address as Address;
  console.log(`network      ${rail.name} (chainId ${chainId})`);
  console.log(`deployer     ${from} (no role on the desk)`);
  console.log(`MAG7 fund    ${fundAddress}`);
  console.log(`terms        strike +${Number(STRIKE_BPS) / 100}%, volatility ${Number(VOLATILITY_WAD) / 1e16}%, rate ${Number(RATE_WAD) / 1e16}%\n`);

  const args = [fundAddress, STRIKE_BPS, VOLATILITY_WAD, RATE_WAD] as const;
  const artifact = await hre.artifacts.readArtifact("GrabitCallDesk");
  const nonce = await publicClient.getTransactionCount({ address: from, blockTag: "pending" });
  const hash = await deployer.deployContract({ abi: artifact.abi as Abi, bytecode: artifact.bytecode as Hex, args: [...args], nonce, gas: DEPLOY_GAS });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deployment reverted: ${hash}`);
  const desk = await hre.viem.getContractAt("GrabitCallDesk", receipt.contractAddress);
  console.log(`  ${desk.address}  (transaction ${hash}, block ${receipt.blockNumber}, gas ${receipt.gasUsed})`);
  for (let attempt = 0; attempt < 15 && ((await publicClient.getCode({ address: desk.address })) ?? "0x") === "0x"; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }

  // Read the wiring back. The public RPC is load-balanced, so retry briefly.
  const checks: Array<[string, () => Promise<string>, string]> = [
    ["desk.fund", () => desk.read.fund(), fundAddress],
    ["desk.dollar", () => desk.read.dollar(), dollarRecord.address],
    ["desk.registry", () => desk.read.registry(), deployment.contracts.GrabitNavRegistry.address],
    ["desk.strikeBps", async () => String(await desk.read.strikeBps()), String(STRIKE_BPS)],
    ["desk.volatilityWad", async () => String(await desk.read.volatilityWad()), String(VOLATILITY_WAD)],
    ["desk.rateWad", async () => String(await desk.read.rateWad()), String(RATE_WAD)],
    ["desk.pendingEpoch", async () => String(await desk.read.pendingEpoch()), "1"],
  ];
  for (const [label, read, expected] of checks) {
    let actual = await read().catch(() => "");
    for (let attempt = 1; attempt < 15 && actual.toLowerCase() !== expected.toLowerCase(); attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 1_000));
      actual = await read().catch(() => "");
    }
    if (actual.toLowerCase() !== expected.toLowerCase()) throw new Error(`wiring failed: ${label} is ${actual}, expected ${expected}`);
    console.log(`  ok  ${label} = ${actual}`);
  }

  deployment.contracts.GrabitCallDesk = { address: desk.address, deployedAt: new Date().toISOString(), deploymentTransaction: hash, block: Number(receipt.blockNumber), constructorArgs: args.map(String) };
  writeFileSync(deploymentPath(rail), `${JSON.stringify(deployment, null, 2)}\n`);
  console.log(`\nwrote ${deploymentPath(rail)}`);
  console.log(`Pin lib/deployment.ts: callDesk "${desk.address.toLowerCase()}", blocks.callDesk ${receipt.blockNumber}.`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

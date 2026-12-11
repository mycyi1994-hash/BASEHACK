/**
 * The Base mainnet read-only set in one command (scripts/_mainnet.ts): GrabitFeedNav with a fresh
 * MAG7 fixing, two GrabitSessionGuards around it (one per session mode: Extended, US trading hours,
 * and FeedHours, the feeds' live hours), and GrabitIndexFactory with the 13-feed allowlist.
 * They hold nothing and have no owner; this costs real gas, a few cents, and needs the user's
 * approval (AGENTS.md). Rehearse it first: `npm run rehearse` runs the same routine on a Base
 * mainnet fork.
 *
 * Keys come from onchain/.env only: DEPLOYER_PRIVATE_KEY, a key of its own that is never one of the
 * Base Sepolia keys; it pays the gas and gets no role. ETHERSCAN_API_KEY (optional) verifies the
 * four on Basescan at the end. BASE_MAINNET_RPC_URL overrides https://mainnet.base.org.
 *
 * It shows the pre-flight (feeds, fixing, ETH/USD, cost in ETH and USD, balance) and asks for the
 * typed phrase "deploy base mainnet" unless --yes is passed. It writes deployments/base-mainnet.json
 * after every transaction (a rerun resumes), regenerates lib/deployment-generated.ts
 * (BASE_MAINNET_DEPLOYMENT) and the Basescan upload files.
 *
 * `--with-indicative` adds a fifth, optional contract after the set: GrabitIndicativeNav, the
 * weekend indicative value from the pinned Aerodrome pools' TWAP (never a NAV). Before anything is
 * sent it reads each pool's observation ring; if one cannot cover the 30-minute window it prints the
 * increaseObservationCardinalityNext calls that would be needed with their cost and stops, sending
 * none. It has its own cost line and its own typed confirmation, and can be added to a set deployed
 * earlier by running the command again with the flag.
 *
 * `--with-adapters` adds the reference integrations (scripts/_adapters.ts): a GrabitSessionGuard
 * around the Coinbase NVDA feed, GrabitMorphoOracle (NVDAc / USDC) and GrabitGuardedAggregator over
 * it, and SessionAwareConsumer around the MAG7 guard. Four more transactions with their own cost line
 * and typed confirmation; they hold nothing and have no owner.
 *
 * Run: npm run deploy:mainnet-readonly [-- --yes] [-- --with-indicative] [-- --with-adapters]
 */
import hre from "hardhat";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PublicClient, WalletClient } from "viem";
import { BASE_MAINNET } from "./_deployment";
import { MAINNET_RECORD_PATH, pinsFromMainnet, writeGeneratedPins, type MainnetRecord } from "./_pins";
import { newMainnetRecord, providerFetch, runMainnetReadonly } from "./_mainnet";
import { exportVerification, verifyOnExplorer } from "./_verify";
import { addressOfKey, confirmTyped, flag } from "./_operator";

async function main() {
  if (hre.network.name !== "base") throw new Error("Run with --network base (npm run deploy:mainnet-readonly does).");
  const deployerAddress = addressOfKey("DEPLOYER_PRIVATE_KEY");
  if (!deployerAddress) throw new Error("Set DEPLOYER_PRIVATE_KEY in onchain/.env: a fresh key holding a little ETH on Base, used for nothing else.");
  for (const name of ["ADMIN_PRIVATE_KEY", "RELAYER_PRIVATE_KEY", "KEEPER_PRIVATE_KEY", "FAUCET_PRIVATE_KEY"]) {
    if (addressOfKey(name)?.toLowerCase() === deployerAddress.toLowerCase()) throw new Error(`DEPLOYER_PRIVATE_KEY is the same key as ${name}; the mainnet deployer must be a key of its own.`);
  }
  const publicClient = (await hre.viem.getPublicClient()) as unknown as PublicClient;
  const deployer = (await hre.viem.getWalletClient(deployerAddress)) as unknown as WalletClient;
  const record: MainnetRecord = existsSync(MAINNET_RECORD_PATH) ? (JSON.parse(readFileSync(MAINNET_RECORD_PATH, "utf8")) as MainnetRecord) : newMainnetRecord(deployerAddress);
  await hre.run("compile", { quiet: true });
  console.log(`pre-flight (${BASE_MAINNET.name}, deployer ${deployerAddress}${existsSync(MAINNET_RECORD_PATH) ? `, resuming ${MAINNET_RECORD_PATH}` : ""})`);
  const { preflight } = await runMainnetReadonly({
    hre, publicClient, deployer, record, live: true, fetcher: providerFetch(hre.network.provider),
    save: value => { mkdirSync(dirname(MAINNET_RECORD_PATH), { recursive: true }); writeFileSync(MAINNET_RECORD_PATH, `${JSON.stringify(value, null, 2)}\n`); },
    log: line => console.log(line),
    withIndicative: flag("WITH_INDICATIVE"),
    confirmIndicative: async summary => {
      console.log(`\nGrabitIndicativeNav (optional): one more transaction, about ${summary.estimate.eth} ETH ($${summary.estimate.usd.toFixed(4)}). It reads ${summary.pools.length} Aerodrome pools over ${summary.windowSeconds / 60} minutes and holds nothing. Its value is indicative, never a NAV.`);
      await confirmTyped("deploy indicative", "deploy it");
    },
    withAdapters: flag("WITH_ADAPTERS"),
    confirmAdapters: async summary => {
      console.log(`\nReference integrations (optional): ${summary.contracts.join(", ")}, around ${summary.feed.description} (${summary.feed.address}) and Chainlink USDC / USD. At most ${summary.estimate.eth} ETH ($${summary.estimate.usd.toFixed(4)}). They hold nothing and have no owner.`);
      await confirmTyped("deploy adapters", "deploy them");
    },
    confirm: async summary => {
      console.log("\nMAG7 units of the fixing:");
      for (const holding of summary.fixing.holdings) console.log(`  ${holding.symbol.padEnd(7)} ${holding.feed}  answer ${holding.answer}  units ${holding.unitsWad}`);
      console.log(`\nThis sends ${Object.keys(summary.estimate.byStep).length} transactions to Base mainnet, costing about ${summary.estimate.eth} ETH ($${summary.estimate.usd.toFixed(4)}). They hold no funds and have no owner.`);
      await confirmTyped("deploy base mainnet", "deploy them");
    },
  });
  const pinsPath = writeGeneratedPins({ mainnet: record });
  const pins = pinsFromMainnet(record);
  const verification = await exportVerification(hre, record.contracts as never, { key: "base-mainnet", name: BASE_MAINNET.name, chainId: BASE_MAINNET.chainId, explorer: BASE_MAINNET.explorer }, () => undefined);
  if (process.env.ETHERSCAN_API_KEY && !flag("NO_VERIFY")) {
    console.log("\nverifying on Basescan");
    await verifyOnExplorer(hre, record.contracts as never);
  }
  console.log(`
── done ──────────────────────────────────────────────────────────────────────
GrabitFeedNav       ${record.contracts.GrabitFeedNav!.address}
GrabitSessionGuard  ${pins.sessionGuard} (Extended: US trading hours)
GrabitSessionGuard  ${pins.sessionGuardFeedHours} (FeedHours: the feeds' live hours)
GrabitIndexFactory  ${pins.indexFactory} (block ${pins.indexFactoryBlock})
GrabitIndicativeNav ${pins.indicativeNav ?? "not deployed (optional: rerun with -- --with-indicative)"}
GrabitMorphoOracle  ${pins.morphoOracle ?? "not deployed (optional: rerun with -- --with-adapters)"}
GrabitGuardedAggregator ${pins.guardedAggregator ?? "not deployed"}
SessionAwareConsumer ${pins.consumer ?? "not deployed"}
${preflight ? `pre-flight estimate ${preflight.estimate.eth} ETH ($${preflight.estimate.usd.toFixed(4)})` : "(resumed: no pre-flight)"}
Wrote ${MAINNET_RECORD_PATH}, ${pinsPath} (BASE_MAINNET_DEPLOYMENT) and ${verification}.
Commit them, rebuild and deploy the app: Indexes then offers "Create on Base", and the closed-market
notice adds the guard's reading.${process.env.ETHERSCAN_API_KEY ? "" : " Verify with `npm run verify:mainnet` once ETHERSCAN_API_KEY is set, or upload the files by hand."}`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

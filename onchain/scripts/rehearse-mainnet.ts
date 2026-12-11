/**
 * Rehearses `npm run deploy:mainnet-readonly` on a Base mainnet fork at a pinned block (FORK_BLOCK,
 * default 63287574: 28 Nov 2026 06:38:10 UTC, every feed under 16 hours old), in memory: the same
 * routine (scripts/_mainnet.ts) with a Hardhat test account as the deployer, interrupted after
 * GrabitFeedNav and resumed, then:
 *
 *   - GrabitFeedNav answers exactly the app's arithmetic over the fork's feed answers;
 *   - GrabitSessionGuard says the market is closed at the fork's Saturday and reverts the strict read;
 *   - the app's createIndexCall, sent from another test account, creates an index the app's
 *     readIndexList and readIndex then read back and recompute;
 *   - the app's Base mainnet pins from the record (pinsFromMainnet);
 *   - the optional fourth contract (`--with-indicative`): the pools' pre-flight, GrabitIndicativeNav
 *     added to the finished set, and its indicative value equal to the app's own from the same reads;
 *   - the cost: the gas the fork measured, priced at Base's fees and ETH/USD now (read-only calls
 *     to the live RPC) and at the fork block.
 *
 * Writes the `mainnet` part of onchain/rehearsal/last-run.json. Nothing is broadcast.
 *
 * Run: npm run rehearse (both parts) or npm run rehearse:mainnet
 */
import hre from "hardhat";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, getAddress, http, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { base } from "viem/chains";
import { setTestMainnetDeployment } from "../../lib/deployment";
import { createIndexCall, readIndex, readIndexList } from "../../lib/stocks/index-builder";
import { BASE_MAINNET } from "./_deployment";
import { pinsFromMainnet, type MainnetRecord } from "./_pins";
import { newMainnetRecord, providerFetch, runMainnetReadonly, type AdaptersSummary, type IndicativeSummary, type PreflightSummary } from "./_mainnet";
import { readChainlinkPrices } from "../../lib/stocks/chainlink-prices";
import { indicativeValue, readPoolTwaps } from "../../lib/stocks/indicative";
import { StopAfterError } from "./_stack";
import { estimateCost, eth, readEthUsd, usdOf } from "./_gas";
import { REHEARSAL_DIR, writePart, type Check } from "./_rehearsal";
import { liveMultipliers, stubB20Multipliers } from "./_b20-stub";
import { COINBASE_STOCKS } from "../../lib/stocks/constituents";

const FORK_RPC = process.env.FORK_RPC_URL || BASE_MAINNET.rpcUrl;
const FORK_BLOCK = Number(process.env.FORK_BLOCK || "63287574");
const checks: Check[] = [];

async function main() {
  if (hre.network.name !== "hardhat" || hre.network.config.chainId !== 8453) throw new Error("Run on the in-process network with HARDHAT_CHAIN_ID=8453 (npm run rehearse:mainnet sets it).");
  const startedAt = new Date().toISOString();
  await hre.network.provider.request({ method: "hardhat_reset", params: [{ forking: { jsonRpcUrl: FORK_RPC, blockNumber: FORK_BLOCK } }] });
  const publicClient = (await hre.viem.getPublicClient()) as unknown as PublicClient;
  const forked = await publicClient.getBlock({ blockNumber: BigInt(FORK_BLOCK) });
  // Calls run on a local block after the fork block: the node knows no hardfork history for Base's own blocks.
  await hre.network.provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(forked.timestamp + 2n)] });
  await hre.network.provider.request({ method: "evm_mine", params: [] });
  // B20 tokens do not run on the fork; Coinbase's OracleRegistry needs their multiplier() (scripts/_b20-stub.ts).
  await stubB20Multipliers(hre.network.provider, await liveMultipliers(FORK_RPC, BigInt(FORK_BLOCK), COINBASE_STOCKS.map(stock => stock.token)));
  const [deployer, creator] = (await hre.viem.getWalletClients()) as unknown as WalletClient[];
  const fetcher = providerFetch(hre.network.provider);
  const record = newMainnetRecord(deployer.account!.address);
  const recordPath = join(REHEARSAL_DIR, "base-mainnet.fork.json");
  const lines: string[] = [];
  const captured: { preflight: PreflightSummary | null } = { preflight: null };
  const options = {
    hre, publicClient, deployer, record, live: false, fetcher,
    save: (value: MainnetRecord) => writeFileSync(recordPath, `${JSON.stringify(value, null, 2)}\n`),
    log: (line: string) => { lines.push(line); console.log(line); },
    confirm: async (preflight: PreflightSummary) => { captured.preflight ??= preflight; },
  };
  console.log(`rehearsal: Base mainnet fork at block ${FORK_BLOCK} (${new Date(Number(forked.timestamp) * 1000).toISOString()}), in memory\n`);
  await check("pre-flight passes on the fork: feeds, fixing, ETH/USD on chain, cost and balance", async () => {
    try {
      await runMainnetReadonly({ ...options, stopAfter: "feedNav" });
    } catch (error) {
      if (!(error instanceof StopAfterError)) throw error;
    }
    const s = captured.preflight;
    if (!s) throw new Error("no pre-flight summary");
    return `${s.feeds.length} feeds; fixing at block ${s.fixing.block}, NAV $${(Number(s.fixing.navPerShareMicros) / 1e6).toFixed(6)}; ETH/USD $${(Number(s.ethUsd.answer) / 1e8).toFixed(2)} (${s.ethUsd.checks[0]}); eth_estimateGas ${s.estimate.gas} for the four deployments`;
  });
  await check("an interrupted run (stopped after GrabitFeedNav) resumes without deploying it again", async () => {
    // The run stopped right after the transaction landed: the step holds the address; the contract entry is written on resume.
    const feedNav = record.steps.feedNav?.data?.address;
    if (!feedNav || record.steps.feedNav.status !== "done") throw new Error("the GrabitFeedNav step was not recorded");
    const { runner } = await runMainnetReadonly(options);
    if (getAddress(record.contracts.GrabitFeedNav!.address) !== getAddress(feedNav) || runner.sent.some(tx => tx.id === "feedNav")) throw new Error("GrabitFeedNav was deployed again");
    return `${runner.sent.map(tx => tx.id).join(", ")} sent; GrabitFeedNav ${feedNav} kept`;
  });
  const readBack = lines.filter(line => line.startsWith("  ok    Grabit"));
  await check("GrabitFeedNav answers the app's arithmetic, both guards wrap it, the factory allows the 13 feeds", async () => {
    if (readBack.length < 5) throw new Error(`read-back lines: ${readBack.join(" | ")}`);
    return readBack.map(line => line.slice(8)).join("; ");
  });
  const feedNav = getAddress(record.contracts.GrabitFeedNav!.address);
  const guard = getAddress(record.contracts.GrabitSessionGuard!.address);
  await check("the session guard reports the fork's Saturday as closed and reverts the strict read", async () => {
    const guardContract = await hre.viem.getContractAt("GrabitSessionGuard", guard);
    const [state, nextOpen] = await guardContract.read.sessionStatus();
    if (state !== 1) throw new Error(`state ${state}, not Weekend`);
    let reverted = "";
    try { await guardContract.read.latestRoundData(); } catch (error) { reverted = String((error as Error).message).match(/MarketClosed\([^)]*\)/)?.[0] ?? "reverted"; }
    if (!reverted) throw new Error("latestRoundData() answered while closed");
    const unchecked = await guardContract.read.latestRoundDataUnchecked();
    const direct = await (await hre.viem.getContractAt("GrabitFeedNav", feedNav)).read.latestRoundData();
    if (unchecked[1] !== direct[1]) throw new Error("the unchecked read differs from GrabitFeedNav");
    // The FeedHours guard: also closed on a Saturday, but it reopens on Sunday at 20:00 New York, eight hours earlier.
    const feedHours = await hre.viem.getContractAt("GrabitSessionGuard", getAddress(record.contracts.GrabitSessionGuardFeedHours!.address));
    const [feedState, feedNextOpen] = await feedHours.read.sessionStatus();
    if ((await feedHours.read.mode()) !== 1 || (await guardContract.read.mode()) !== 0) throw new Error("the two guards do not carry the two session modes");
    if (feedState !== 1 || nextOpen - feedNextOpen !== 8n * 3600n) throw new Error(`the FeedHours guard says state ${feedState}, next open ${feedNextOpen}`);
    return `Weekend, next open ${new Date(Number(nextOpen) * 1000).toISOString()}; latestRoundData() ${reverted}; latestRoundDataUnchecked() = GrabitFeedNav's ${direct[1]}; the FeedHours guard: Weekend, next open ${new Date(Number(feedNextOpen) * 1000).toISOString()}`;
  });
  const pins = pinsFromMainnet(record);
  await check("the app creates an index through the pinned factory and reads it back", async () => {
    setTestMainnetDeployment(pins);
    try {
      const call = createIndexCall("AI chips and cloud", "AICLOUD", [{ symbol: "NVDAc", weightBps: 5_000 }, { symbol: "MSFTc", weightBps: 2_500 }, { symbol: "GOOGLc", weightBps: 2_500 }]);
      const hash = await creator.sendTransaction({ account: creator.account!, chain: creator.chain, to: call.to as Address, data: call.data as Hex });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`createIndex reverted: ${hash}`);
      const list = await readIndexList(fetcher);
      const index = list.indexes[0];
      if (!index || list.total !== 1) throw new Error(`the app lists ${list.total} indexes`);
      const detail = await readIndex(index.address, fetcher);
      if (!detail?.matches) throw new Error(`the app's recomputation does not match: ${JSON.stringify(detail?.onchain)}`);
      return `${index.symbol} at ${index.address}: NAV ${detail.onchain.nav} on chain = ${detail.recomputed} recomputed by the app; createIndex gas ${receipt.gasUsed}`;
    } finally {
      setTestMainnetDeployment(null);
    }
  });

  let indicativeSummary: IndicativeSummary | null = null;
  await check("--with-indicative adds GrabitIndicativeNav to the finished set after its pools' pre-flight, and it gives the app's indicative value", async () => {
    const { runner } = await runMainnetReadonly({ ...options, withIndicative: true, confirmIndicative: async summary => { indicativeSummary = summary; } });
    if (runner.sent.map(tx => tx.id).join() !== "indicativeNav") throw new Error(`sent ${runner.sent.map(tx => tx.id).join(", ")}`);
    const address = getAddress(record.contracts.GrabitIndicativeNav!.address);
    const contract = await hre.viem.getContractAt("GrabitIndicativeNav", address);
    const block = (await publicClient.getBlock()).number;
    const [value, frozenNav, deviationBps, status] = await contract.read.indicativeStatus({ blockNumber: block });
    // The app's arithmetic over the pools' TWAPs and the feeds' answers at the same block.
    const twaps = await readPoolTwaps(fetcher);
    const feeds = await readChainlinkPrices(fetcher);
    const app = indicativeValue(record.fixing!.holdings.map(holding => {
      const twap = twaps.twaps.find(entry => entry.symbol === holding.symbol)!;
      return { unitsWad: BigInt(holding.unitsWad), twapTick: twap.twapTick, spotTick: twap.spotTick, stableIsToken0: twap.stableIsToken0, answer: BigInt(feeds.prices.find(price => price.symbol === holding.symbol)!.answer) };
    }));
    if (status !== 0 || app.status !== "ok" || app.value8 !== value || app.frozenNav8 !== frozenNav) throw new Error(`contract ${value} (status ${status}); app ${app.value8} (${app.status})`);
    const [, source] = await contract.read.sessionAwareValue();
    if (source !== 1) throw new Error("sessionAwareValue() did not take the indicative value on the fork's Saturday");
    return `${indicativeSummary?.pools.length} pools cover ${(indicativeSummary?.windowSeconds ?? 0) / 60} minutes (${indicativeSummary?.pools[0].observationCardinality} slots each); GrabitIndicativeNav ${address}: indicative ${value} against the frozen NAV ${frozenNav} (${deviationBps} bps), identical to the app's; sessionAwareValue() source IndicativeTwap; deployment ${record.steps.indicativeNav.gasUsed} gas`;
  });

  let adaptersSummary: AdaptersSummary | null = null;
  await check("--with-adapters adds the reference integrations around the real NVDA feed and the MAG7 guard, and on the fork's Saturday each refuses with MarketClosed", async () => {
    const { runner } = await runMainnetReadonly({ ...options, withAdapters: true, confirmAdapters: async summary => { adaptersSummary = summary; } });
    if (runner.sent.map(tx => tx.id).join() !== "adapterGuard,morphoOracle,guardedAggregator,consumer") throw new Error(`sent ${runner.sent.map(tx => tx.id).join(", ")}`);
    const morpho = await hre.viem.getContractAt("GrabitMorphoOracle", getAddress(record.contracts.GrabitMorphoOracle!.address));
    const aggregator = await hre.viem.getContractAt("GrabitGuardedAggregator", getAddress(record.contracts.GrabitGuardedAggregator!.address));
    const consumer = await hre.viem.getContractAt("SessionAwareConsumer", getAddress(record.contracts.SessionAwareConsumer!.address));
    const refused = async (read: () => Promise<unknown>) => {
      try {
        await read();
        return false;
      } catch (error) {
        return /MarketClosed/.test(String((error as Error).message));
      }
    };
    if (!(await refused(() => morpho.read.price()))) throw new Error("GrabitMorphoOracle.price() did not revert MarketClosed on the fork's Saturday");
    if (!(await refused(() => aggregator.read.latestAnswer()))) throw new Error("GrabitGuardedAggregator.latestAnswer() did not revert MarketClosed on the fork's Saturday");
    const [open, state, nextOpen] = await consumer.read.canSettle();
    if (open || nextOpen === 0n) throw new Error(`SessionAwareConsumer.canSettle() answered open ${open}, state ${state}, next open ${nextOpen}`);
    const used = ["adapterGuard", "morphoOracle", "guardedAggregator", "consumer"].map(id => `${id} ${record.steps[id].gasUsed}`).join(", ");
    return `${adaptersSummary?.feed.description} ${adaptersSummary?.feed.address}; price() and latestAnswer() revert MarketClosed; canSettle() closed (state ${state}, next open ${new Date(Number(nextOpen) * 1000).toISOString()}); gas ${used}`;
  });

  // What the deploy costs: the fork's measured gas at Base's fees now (read-only) and at the fork block.
  const steps = record.steps;
  const plan = ["feedNav", "sessionGuard", "sessionGuardFeedHours", "indexFactory"].map(id => ({ id, label: steps[id].label, gasLimit: BigInt(steps[id].gasUsed!), gasUsed: BigInt(steps[id].gasUsed!), inputBytes: steps[id].inputBytes! }));
  const gas = plan.reduce((sum, tx) => sum + tx.gasUsed, 0n);
  // The fork prices gas at Hardhat's own local base fee, not Base's: the cost is priced at Base's fees read live.
  const forkEthUsd = await readEthUsd(publicClient);
  let liveCost: Record<string, string | number> | { error: string };
  try {
    const live = createPublicClient({ chain: base, transport: http(FORK_RPC, { timeout: 15_000 }) }) as unknown as PublicClient;
    const now = await estimateCost(live, plan);
    const ethUsd = await readEthUsd(live);
    liveCost = {
      readAt: new Date().toISOString(), maxFeePerGasWei: now.maxFeePerGas.toString(), l2: eth(now.l2Wei, 8), l1DataFeeUpperBound: now.l1Wei === null ? "unavailable" : eth(now.l1Wei, 8),
      total: eth(now.totalWei, 8), usd: Number(usdOf(now.totalWei, ethUsd.answer).toFixed(4)), withMarginUsd: Number(usdOf(now.requiredWei, ethUsd.answer).toFixed(4)), ethUsd: Number(ethUsd.answer) / 1e8, ethUsdChecks: ethUsd.checks.join("; "),
    };
  } catch (error) {
    liveCost = { error: `Base was not reachable for the fee read: ${String((error as Error).message).split("\n")[0]}` };
  }
  writePart("mainnet", {
    status: checks.every(c => c.ok) ? "passed" : "failed",
    startedAt, finishedAt: new Date().toISOString(),
    fork: { rpc: FORK_RPC, block: FORK_BLOCK, blockTime: new Date(Number(forked.timestamp) * 1000).toISOString(), chainId: 8453 },
    checks,
    contracts: { GrabitFeedNav: feedNav, GrabitSessionGuard: guard, GrabitSessionGuardFeedHours: pins.sessionGuardFeedHours, GrabitIndexFactory: pins.indexFactory },
    optional: { GrabitIndicativeNav: record.contracts.GrabitIndicativeNav?.address ?? null, gas: record.steps.indicativeNav?.gasUsed ?? null, note: "Deployed only with --with-indicative; not part of the default set or its gas and cost below." },
    adapters: { contracts: { GrabitSessionGuardNvda: record.contracts.GrabitSessionGuardNvda?.address ?? null, GrabitMorphoOracle: record.contracts.GrabitMorphoOracle?.address ?? null, GrabitGuardedAggregator: record.contracts.GrabitGuardedAggregator?.address ?? null, SessionAwareConsumer: record.contracts.SessionAwareConsumer?.address ?? null }, gas: Object.fromEntries(["adapterGuard", "morphoOracle", "guardedAggregator", "consumer"].map(id => [id, record.steps[id]?.gasUsed ?? null])), note: "Deployed only with --with-adapters; not part of the default set or its gas and cost below." },
    fixing: record.fixing,
    gas: { deploy: gas.toString(), byStep: Object.fromEntries(plan.map(tx => [tx.id, tx.gasUsed.toString()])) },
    cost: {
      ethUsdAtForkBlock: Number(forkEthUsd.answer) / 1e8,
      ethUsdChecksAtForkBlock: forkEthUsd.checks.join("; "),
      now: liveCost,
      note: "Hardhat's fork prices gas at its own local base fee (about 1 gwei), not Base's; the deploy's pre-flight on Base reads Base's live fee",
    },
    preflightGasEstimate: captured.preflight?.estimate.byStep ?? null,
    pins,
    pinsWithIndicative: pinsFromMainnet(record),
    record: "onchain/rehearsal/base-mainnet.fork.json",
  });
  console.log(`\nrehearsal (Base mainnet read-only set) ${checks.every(c => c.ok) ? "passed" : "FAILED"}: ${checks.filter(c => c.ok).length}/${checks.length} checks; ${gas} gas`);
  if ("usd" in liveCost) console.log(`Base mainnet now: ${liveCost.total} ≈ $${liveCost.usd} ($${liveCost.withMarginUsd} with the 50% margin)`);
}

async function check(step: string, run: () => Promise<string>) {
  const started = Date.now();
  try {
    const detail = await run();
    checks.push({ step, ok: true, detail, ms: Date.now() - started });
    console.log(`  PASS  ${step}\n        ${detail}`);
  } catch (error) {
    checks.push({ step, ok: false, detail: String((error as Error).message ?? error).split("\n")[0], ms: Date.now() - started });
    console.log(`  FAIL  ${step}\n        ${String((error as Error).message ?? error).split("\n")[0]}`);
    throw error;
  }
}

main().catch(error => {
  if (checks.length) writePart("mainnet", { status: "failed", failedAt: new Date().toISOString(), checks, error: String(error?.message ?? error).split("\n")[0] });
  console.error(error);
  process.exitCode = 1;
});

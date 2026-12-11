/**
 * The Base mainnet read-only set, shared by `npm run deploy:mainnet-readonly` (Base) and the
 * rehearsal on a Base mainnet fork:
 *
 *   GrabitFeedNav       the MAG7 NAV on chain from the seven Coinbase NAV feeds, with the units of a
 *                       fresh fixing: the app's own evaluateBasket (fixBasket at the $100 inception
 *                       NAV, equal weight, no earlier basket) over the feeds read through the same RPC
 *                       at the latest block when the run starts; that block, every answer and the
 *                       units are recorded under `fixing`. It reads each token's pause flag from
 *                       Coinbase's OracleRegistry (lib/stocks/oracle-registry.ts)
 *   GrabitSessionGuard  around that GrabitFeedNav, twice, one per session mode: Extended, US trading
 *                       hours (BASE_MAINNET_DEPLOYMENT.sessionGuard, the one the app has always
 *                       pinned), and FeedHours, the hours the feeds are live
 *                       (BASE_MAINNET_DEPLOYMENT.sessionGuardFeedHours), for an integrator that
 *                       wants "closed" to mean the feed is frozen, not that New York is asleep
 *   GrabitIndexFactory  with the 13-feed universe of lib/stocks/index-universe.ts as its allowlist
 *
 * Optionally (`withIndicative`, the deploy's `--with-indicative`; never part of the default set), a
 * fourth: GrabitIndicativeNav, the weekend indicative value of that GrabitFeedNav's basket from the
 * pinned Aerodrome Slipstream pools' TWAP (scripts/_indicative.ts). Its pre-flight reads each pool's
 * observation ring before anything is sent and, where one cannot cover the window, says which
 * increaseObservationCardinalityNext calls would be needed and their cost, and stops: it sends none.
 *
 * None has an owner or holds anything; the deployer gets no role. Pre-flight before anything is
 * sent: chain id 8453; every universe feed's description and decimals as pinned and its answer
 * fresh; the fixing publishable by the app's rules; Coinbase's OracleRegistry answering for each
 * MAG7 token with no pause; Chainlink ETH/USD on Base checked on chain; the
 * cost in ETH and USD (eth_estimateGas for each deployment plus the L1 data fee upper bound); the
 * deployer's balance; then the caller's confirmation. Every transaction is a resumable step (the
 * Runner of scripts/_stack.ts).
 */
import type { HardhatRuntimeEnvironment } from "hardhat/types";
import { encodeDeployData, formatEther, getAddress, getContractAddress, parseAbi, type Abi, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { STOCKS_PRODUCT, WAD, basketNavMicros, constituentsWithAddresses, evaluateBasket, type Basket } from "../../lib/stocks/basket";
import { FEED_MAX_AGE_MS, readChainlinkPrices } from "../../lib/stocks/chainlink-prices";
import { COINBASE_STOCKS } from "../../lib/stocks/constituents";
import { INDEX_UNIVERSE } from "../../lib/stocks/index-universe";
import { ORACLE_REGISTRY } from "../../lib/stocks/oracle-registry";
import { feedQuotes } from "../../lib/stocks/prices";
import type { Deployment, StepRecord } from "./_deployment";
import type { MainnetRecord } from "./_pins";
import { Runner, SESSION_MODE, gitSource, type StackOptions } from "./_stack";
import { estimateCost, eth, readEthUsd, usdOf, type EthUsd, type PlannedTx } from "./_gas";
import { growthCost, indicativeArguments, indicativeConstituents, indicativePreflight } from "./_indicative";
import { INDICATIVE, INDICATIVE_STATUS } from "../../lib/stocks/indicative";
import { ADAPTER_FEED_ABI, ADAPTER_GAS_FALLBACK, ADAPTER_STOCK, USDC_USD_FEED, adapterGuardArguments, consumerArguments, guardedAggregatorArguments, morphoOracleArguments } from "./_adapters";

export const FEED_NAV_DESCRIPTION = "Grabit MAG7 / USD";
export const MAX_FEED_AGE_SECONDS = BigInt(FEED_MAX_AGE_MS / 1000);
/** One guard's deployment cost (about 1.26 million gas on Hardhat with the 2026–2028 calendar and both session modes), with headroom: it cannot be estimated before the GrabitFeedNav it wraps exists. */
const GUARD_GAS_ESTIMATE = 1_400_000n;
const FEED_ABI = parseAbi([
  "function description() view returns (string)",
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
]);
const REGISTRY_ABI = parseAbi(["function getOracleParams(address token) view returns (uint256 multiplier, bool paused)"]);

export interface MainnetOptions {
  hre: HardhatRuntimeEnvironment;
  publicClient: PublicClient;
  deployer: WalletClient;
  record: MainnetRecord;
  save: (record: MainnetRecord) => void;
  log: (line: string) => void;
  live: boolean;
  /** The JSON-RPC fetch the app's feed reader uses: through the same node as the deploy. */
  fetcher: typeof fetch;
  /** Shown the pre-flight summary; throws to stop before anything is sent. */
  confirm: (summary: PreflightSummary) => Promise<void>;
  stopAfter?: string;
  /** Also deploy GrabitIndicativeNav after the set (--with-indicative). Off by default. */
  withIndicative?: boolean;
  /** Shown the optional contract's cost before it is sent; throws to stop. Required with `withIndicative`. */
  confirmIndicative?: (summary: IndicativeSummary) => Promise<void>;
  /** Also deploy the reference integrations after the set (--with-adapters, scripts/_adapters.ts). Off by default. */
  withAdapters?: boolean;
  /** Shown the adapters' cost before any is sent; throws to stop. Required with `withAdapters`. */
  confirmAdapters?: (summary: AdaptersSummary) => Promise<void>;
}

export interface AdaptersSummary {
  feed: { symbol: string; address: string; description: string; answer: string; ageSeconds: number };
  quoteFeed: { address: string; description: string; answer: string };
  contracts: string[];
  estimate: { gas: string; eth: string; usd: number; requiredUsd: number };
}

export interface IndicativeSummary {
  windowSeconds: number;
  pools: Array<{ symbol: string; pool: string; observationCardinality: number; coversWindow: boolean; note: string }>;
  estimate: { gas: string; eth: string; usd: number; requiredUsd: number };
}

export interface PreflightSummary {
  block: number;
  feeds: Array<{ symbol: string; feed: string; description: string; decimals: number; answer: string; ageSeconds: number }>;
  fixing: NonNullable<MainnetRecord["fixing"]>;
  ethUsd: EthUsd;
  estimate: { gas: string; maxFeePerGasWei: string; l2Wei: string; l1Wei: string | null; totalWei: string; requiredWei: string; eth: string; usd: number; requiredUsd: number; byStep: Record<string, string> };
  balanceWei: string;
}

export function newMainnetRecord(deployer: Address): MainnetRecord {
  return { chainId: 8453, network: "base", explorer: "https://basescan.org", deployer: getAddress(deployer), deployedAt: new Date().toISOString(), source: gitSource(), steps: {}, contracts: {} };
}

/** The JSON-RPC batches the app's readers send, answered by `provider` (a fork or the live node behind Hardhat). */
export function providerFetch(provider: { request(args: { method: string; params?: unknown[] }): Promise<unknown> }): typeof fetch {
  return (async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] } | Array<{ id: number; method: string; params: unknown[] }>;
    const requests = Array.isArray(body) ? body : [body];
    const answers = [];
    for (const request of requests) {
      try {
        answers.push({ jsonrpc: "2.0", id: request.id, result: await provider.request({ method: request.method, params: request.params }) });
      } catch (error) {
        answers.push({ jsonrpc: "2.0", id: request.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } });
      }
    }
    return new Response(JSON.stringify(Array.isArray(body) ? answers : answers[0]), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Runs (or resumes) the read-only set. */
export async function runMainnetReadonly(o: MainnetOptions): Promise<{ record: MainnetRecord; runner: Runner; preflight: PreflightSummary | null }> {
  const { publicClient, record, log } = o;
  const runner = new Runner({
    hre: o.hre, publicClient, admin: o.deployer, record: record as unknown as Deployment, save: value => o.save(value as unknown as MainnetRecord), log, live: o.live,
    poolManager: { mode: "deploy", owner: o.deployer.account!.address }, freshNav: async () => undefined, stopAfter: o.stopAfter,
  } satisfies StackOptions);
  const deployer = getAddress(o.deployer.account!.address);
  if (deployer !== getAddress(record.deployer)) throw new Error(`The record was started by ${record.deployer}; DEPLOYER_PRIVATE_KEY is ${deployer}.`);
  const chainId = await publicClient.getChainId();
  if (chainId !== 8453) throw new Error(`The RPC reports chain ${chainId}, not Base (8453).`);
  log(`  ok    chain ${chainId} (Base)`);

  // The optional fourth contract's pools, before anything is sent: a pool that cannot cover the
  // window stops the whole run here, with the calls it would need and their cost. None is sent.
  const wantsIndicative = Boolean(o.withIndicative) && !record.contracts.GrabitIndicativeNav;
  if (wantsIndicative) {
    if (!o.confirmIndicative) throw new Error("withIndicative needs confirmIndicative.");
    const pools = await indicativePreflight(publicClient, { pause: o.live ? async () => { await sleep(600); } : undefined });
    for (const [index, line] of pools.lines.entries()) log(`  ${pools.pools[index].plan.ok ? "ok   " : "STOP "} pool ${line}`);
    if (!pools.ok) {
      const fees = await publicClient.estimateFeesPerGas();
      const growth = growthCost(pools.pools, fees.maxFeePerGas);
      throw new Error(
        `GrabitIndicativeNav needs every pool to answer for a ${INDICATIVE.windowSeconds / 60}-minute window, and ${pools.pools.filter(check => !check.plan.ok).map(check => check.symbol).join(", ")} ${growth.calls ? `would need ${growth.calls} increaseObservationCardinalityNext call(s), about ${growth.gas} gas (${formatEther(growth.wei)} ETH at the fee now)` : "cannot be helped by a call now"}. ` +
          "Nothing was sent: growing a pool's observations is a transaction to someone else's contract and needs the user's approval. Run without --with-indicative to deploy the set alone.",
      );
    }
  }

  let preflight: PreflightSummary | null = null;
  /** eth_estimateGas per deployment from the pre-flight; each is sent with 30% more. */
  const estimates: Record<string, bigint> = {};
  const limit = (id: string, fallback: bigint) => ((estimates[id] ?? fallback) * 13n) / 10n;
  const c = record.contracts;
  if (!c.GrabitFeedNav || !c.GrabitSessionGuard || !c.GrabitSessionGuardFeedHours || !c.GrabitIndexFactory) {
    // Every feed of the universe (MAG7's seven are among them): description, decimals and a fresh answer.
    const head = await publicClient.getBlock();
    const feeds: PreflightSummary["feeds"] = [];
    for (const stock of INDEX_UNIVERSE) {
      const feed = getAddress(stock.feed);
      const description = await publicClient.readContract({ address: feed, abi: FEED_ABI, functionName: "description", blockNumber: head.number });
      const decimals = await publicClient.readContract({ address: feed, abi: FEED_ABI, functionName: "decimals", blockNumber: head.number });
      const [, answer, , updatedAt] = await publicClient.readContract({ address: feed, abi: FEED_ABI, functionName: "latestRoundData", blockNumber: head.number });
      if (description !== stock.description) throw new Error(`${stock.symbol}: ${feed} describes itself as "${description}", not "${stock.description}".`);
      if (decimals !== 8) throw new Error(`${stock.symbol}: ${feed} has ${decimals} decimals, not 8.`);
      const age = Number(head.timestamp - updatedAt);
      if (answer <= 0n || age > Number(MAX_FEED_AGE_SECONDS)) throw new Error(`${stock.symbol}: ${feed} answers ${answer}, updated ${age} s ago (the factory and GrabitFeedNav refuse more than ${MAX_FEED_AGE_SECONDS} s). Deploy on a weekday, while the feeds are fresh.`);
      feeds.push({ symbol: stock.symbol, feed, description, decimals, answer: answer.toString(), ageSeconds: age });
      if (o.live) await sleep(150); // mainnet.base.org allows 25 calls a second
    }
    log(`  ok    ${feeds.length} Coinbase NAV feeds at block ${head.number}: descriptions and 8 decimals as pinned, oldest answer ${Math.max(...feeds.map(feed => feed.ageSeconds))} s old`);

    // Coinbase's OracleRegistry, which GrabitFeedNav asks for each MAG7 token's pause flag.
    const registry = getAddress(ORACLE_REGISTRY);
    if (!(await publicClient.getCode({ address: registry, blockNumber: head.number }))) throw new Error(`Coinbase's OracleRegistry ${registry} has no code at block ${head.number}.`);
    const multipliers: string[] = [];
    for (const stock of COINBASE_STOCKS) {
      const [multiplier, paused] = await publicClient.readContract({ address: registry, abi: REGISTRY_ABI, functionName: "getOracleParams", args: [getAddress(stock.token)], blockNumber: head.number });
      if (paused) throw new Error(`${stock.symbol} is paused in Coinbase's OracleRegistry at block ${head.number}: its feed holds its last value during a corporate action. Deploy once it is lifted.`);
      if (multiplier === 0n) throw new Error(`Coinbase's OracleRegistry returns a zero multiplier for ${stock.symbol}.`);
      multipliers.push(`${stock.symbol} ${Number(multiplier) / 1e18}`);
      if (o.live) await sleep(150);
    }
    log(`  ok    Coinbase OracleRegistry ${registry}: none of the seven paused; multipliers ${multipliers.join(", ")}`);

    // The fixing, unless an earlier run already recorded the units it deployed with.
    if (!record.fixing) record.fixing = await fixFromFeeds(o.fetcher);
    const fixing = record.fixing;
    log(`  ok    fixing at block ${fixing.block} (${fixing.blockTime}): $${Number(fixing.inceptionNavMicros) / 1e6} equal weight, NAV $${(Number(fixing.navPerShareMicros) / 1e6).toFixed(6)}`);

    const ethUsd = await readEthUsd(publicClient);
    log(`  ok    ETH/USD ${ethUsd.feed}: ${ethUsd.checks.join("; ")}`);

    // Cost: eth_estimateGas for what can be estimated now, the guard from the rehearsal, plus L1 data.
    const nonce = await publicClient.getTransactionCount({ address: deployer, blockTag: "pending" });
    const feedNavArgs = feedNavArguments(fixing);
    const plan: PlannedTx[] = [];
    const byStep: Record<string, string> = {};
    const add = async (id: string, name: string, args: readonly unknown[], estimate: boolean) => {
      const artifact = await o.hre.artifacts.readArtifact(name);
      const data = encodeDeployData({ abi: artifact.abi as Abi, bytecode: artifact.bytecode as Hex, args: args as never });
      const gas = estimate ? await publicClient.estimateGas({ account: deployer, data }) : GUARD_GAS_ESTIMATE;
      byStep[id] = gas.toString();
      estimates[id] = gas;
      plan.push({ id, label: `deploy ${name}`, gasLimit: gas, inputBytes: (data.length - 2) / 2 });
    };
    if (!c.GrabitFeedNav) await add("feedNav", "GrabitFeedNav", feedNavArgs, true);
    const predictedFeedNav = c.GrabitFeedNav?.address ?? getContractAddress({ from: deployer, nonce: BigInt(nonce) });
    if (!c.GrabitSessionGuard) await add("sessionGuard", "GrabitSessionGuard", [predictedFeedNav, SESSION_MODE.Extended], Boolean(c.GrabitFeedNav));
    if (!c.GrabitSessionGuardFeedHours) await add("sessionGuardFeedHours", "GrabitSessionGuard", [predictedFeedNav, SESSION_MODE.FeedHours], Boolean(c.GrabitFeedNav));
    if (!c.GrabitIndexFactory) await add("indexFactory", "GrabitIndexFactory", factoryArguments(), true);
    const cost = await estimateCost(publicClient, plan);
    const balance = await publicClient.getBalance({ address: deployer });
    preflight = {
      block: Number(head.number), feeds, fixing, ethUsd,
      estimate: {
        gas: cost.gas.toString(), maxFeePerGasWei: cost.maxFeePerGas.toString(), l2Wei: cost.l2Wei.toString(), l1Wei: cost.l1Wei?.toString() ?? null, totalWei: cost.totalWei.toString(), requiredWei: cost.requiredWei.toString(),
        eth: formatEther(cost.totalWei), usd: usdOf(cost.totalWei, ethUsd.answer), requiredUsd: usdOf(cost.requiredWei, ethUsd.answer), byStep,
      },
      balanceWei: balance.toString(),
    };
    log(`  ok    ${plan.length} deployments, ${cost.gas} gas at ${Number(cost.maxFeePerGas) / 1e9} gwei: ${eth(cost.l2Wei, 8)} + L1 data ${cost.l1Wei === null ? "unknown" : eth(cost.l1Wei, 8)} = ${eth(cost.totalWei, 8)} ≈ $${preflight.estimate.usd.toFixed(4)} (with a 50% margin $${preflight.estimate.requiredUsd.toFixed(4)})`);
    if (balance < cost.requiredWei) throw new Error(`The deployer ${deployer} holds ${formatEther(balance)} ETH; the deploy needs ${formatEther(cost.requiredWei)} ETH with the margin.`);
    log(`  ok    deployer balance ${formatEther(balance)} ETH`);
    o.save(record);
    await o.confirm(preflight);
  }

  log("contracts");
  const fixing = record.fixing!;
  const at = (step: StepRecord) => ({ block: step.block!, deploymentTransaction: step.hash! });
  if (!c.GrabitFeedNav) {
    const args = feedNavArguments(fixing);
    const { address, step } = await runner.deploy("feedNav", "GrabitFeedNav", args, limit("feedNav", 400_000n));
    c.GrabitFeedNav = { address, ...at(step), constructorArgs: args.map(value => (Array.isArray(value) ? value.map(String) : String(value))) };
    o.save(record);
  }
  const feedNav = getAddress(c.GrabitFeedNav.address);
  if (!c.GrabitSessionGuard) {
    const { address, step } = await runner.deploy("sessionGuard", "GrabitSessionGuard", [feedNav, SESSION_MODE.Extended], limit("sessionGuard", GUARD_GAS_ESTIMATE));
    c.GrabitSessionGuard = { address, ...at(step), constructorArgs: [feedNav, SESSION_MODE.Extended] };
    o.save(record);
  }
  if (!c.GrabitSessionGuardFeedHours) {
    const { address, step } = await runner.deploy("sessionGuardFeedHours", "GrabitSessionGuard", [feedNav, SESSION_MODE.FeedHours], limit("sessionGuardFeedHours", GUARD_GAS_ESTIMATE));
    c.GrabitSessionGuardFeedHours = { address, ...at(step), constructorArgs: [feedNav, SESSION_MODE.FeedHours] };
    o.save(record);
  }
  if (!c.GrabitIndexFactory) {
    const args = factoryArguments();
    const { address, step } = await runner.deploy("indexFactory", "GrabitIndexFactory", args, limit("indexFactory", 4_000_000n));
    c.GrabitIndexFactory = { address, ...at(step), constructorArgs: [...args] };
    o.save(record);
  }

  if (wantsIndicative) {
    log("optional contract (--with-indicative)");
    const guard = getAddress(c.GrabitSessionGuard!.address);
    const args = indicativeArguments(feedNav, guard, fixing.holdings.map(holding => holding.symbol));
    const artifact = await o.hre.artifacts.readArtifact("GrabitIndicativeNav");
    const data = encodeDeployData({ abi: artifact.abi as Abi, bytecode: artifact.bytecode as Hex, args: args as never });
    // The GrabitFeedNav and the guard exist now, so the node can estimate it.
    const gas = await publicClient.estimateGas({ account: deployer, data });
    const cost = await estimateCost(publicClient, [{ id: "indicativeNav", label: "deploy GrabitIndicativeNav", gasLimit: gas, inputBytes: (data.length - 2) / 2 }]);
    const ethUsd = await readEthUsd(publicClient);
    const balance = await publicClient.getBalance({ address: deployer });
    log(`  ok    GrabitIndicativeNav: ${gas} gas, ${eth(cost.totalWei, 8)} ≈ $${usdOf(cost.totalWei, ethUsd.answer).toFixed(4)} (with a 50% margin $${usdOf(cost.requiredWei, ethUsd.answer).toFixed(4)})`);
    if (balance < cost.requiredWei) throw new Error(`The deployer ${deployer} holds ${formatEther(balance)} ETH; GrabitIndicativeNav needs ${formatEther(cost.requiredWei)} ETH with the margin.`);
    const pools = await indicativePreflight(publicClient, { pause: o.live ? async () => { await sleep(600); } : undefined });
    if (!pools.ok) throw new Error("A pool stopped answering for the window since the pre-flight; GrabitIndicativeNav was not deployed.");
    await o.confirmIndicative!({
      windowSeconds: pools.windowSeconds,
      pools: pools.pools.map(check => ({ symbol: check.symbol, pool: check.pool, observationCardinality: check.observationCardinality, coversWindow: check.coversWindow, note: check.plan.note })),
      estimate: { gas: gas.toString(), eth: formatEther(cost.totalWei), usd: usdOf(cost.totalWei, ethUsd.answer), requiredUsd: usdOf(cost.requiredWei, ethUsd.answer) },
    });
    const { address, step } = await runner.deploy("indicativeNav", "GrabitIndicativeNav", args, (gas * 13n) / 10n);
    c.GrabitIndicativeNav = { address, ...at(step), constructorArgs: args.map(value => (Array.isArray(value) ? value.map(String) : String(value))) };
    o.save(record);
  }

  const adaptersMissing = !c.GrabitSessionGuardNvda || !c.GrabitMorphoOracle || !c.GrabitGuardedAggregator || !c.SessionAwareConsumer;
  if (o.withAdapters && adaptersMissing) {
    if (!o.confirmAdapters) throw new Error("withAdapters needs confirmAdapters.");
    log("optional contracts (--with-adapters)");
    const feed = getAddress(ADAPTER_STOCK.feed);
    const head = await publicClient.getBlock();
    const description = await publicClient.readContract({ address: feed, abi: ADAPTER_FEED_ABI, functionName: "description" });
    if (description !== ADAPTER_STOCK.description) throw new Error(`${feed} describes itself as "${description}", not "${ADAPTER_STOCK.description}".`);
    const [, answer, , updatedAt] = await publicClient.readContract({ address: feed, abi: ADAPTER_FEED_ABI, functionName: "latestRoundData" });
    const quoteDescription = await publicClient.readContract({ address: USDC_USD_FEED, abi: ADAPTER_FEED_ABI, functionName: "description" });
    const quoteDecimals = await publicClient.readContract({ address: USDC_USD_FEED, abi: ADAPTER_FEED_ABI, functionName: "decimals" });
    if (quoteDescription !== "USDC / USD" || quoteDecimals !== 8) throw new Error(`${USDC_USD_FEED} is "${quoteDescription}" with ${quoteDecimals} decimals, not Chainlink USDC / USD.`);
    const [, quoteAnswer] = await publicClient.readContract({ address: USDC_USD_FEED, abi: ADAPTER_FEED_ABI, functionName: "latestRoundData" });
    if (answer <= 0n || quoteAnswer <= 0n) throw new Error(`The feeds answer ${answer} and ${quoteAnswer}; the adapters would refuse them.`);
    log(`  ok    ${ADAPTER_STOCK.description} ${feed}: ${answer}, ${Number(head.timestamp - updatedAt)} s old; Chainlink USDC / USD ${USDC_USD_FEED}: ${quoteAnswer}`);
    // The adapters check the guard's code at deployment, so before it exists their gas is a fixed upper limit.
    const plan: PlannedTx[] = [
      { id: "adapterGuard", label: "deploy GrabitSessionGuard (NVDA)", gasLimit: ADAPTER_GAS_FALLBACK.guard, inputBytes: 12_000 },
      { id: "morphoOracle", label: "deploy GrabitMorphoOracle", gasLimit: ADAPTER_GAS_FALLBACK.morpho, inputBytes: 6_000 },
      { id: "guardedAggregator", label: "deploy GrabitGuardedAggregator", gasLimit: ADAPTER_GAS_FALLBACK.aggregator, inputBytes: 5_000 },
      { id: "consumer", label: "deploy SessionAwareConsumer", gasLimit: ADAPTER_GAS_FALLBACK.consumer, inputBytes: 2_000 },
    ];
    const cost = await estimateCost(publicClient, plan);
    const ethUsd = await readEthUsd(publicClient);
    const balance = await publicClient.getBalance({ address: deployer });
    log(`  ok    4 deployments, at most ${cost.gas} gas: ${eth(cost.totalWei, 8)} ≈ $${usdOf(cost.totalWei, ethUsd.answer).toFixed(4)} (with a 50% margin $${usdOf(cost.requiredWei, ethUsd.answer).toFixed(4)})`);
    if (balance < cost.requiredWei) throw new Error(`The deployer ${deployer} holds ${formatEther(balance)} ETH; the adapters need ${formatEther(cost.requiredWei)} ETH with the margin.`);
    await o.confirmAdapters({
      feed: { symbol: ADAPTER_STOCK.symbol, address: feed, description, answer: answer.toString(), ageSeconds: Number(head.timestamp - updatedAt) },
      quoteFeed: { address: USDC_USD_FEED, description: quoteDescription, answer: quoteAnswer.toString() },
      contracts: plan.map(tx => tx.label.replace(/^deploy /, "")),
      estimate: { gas: cost.gas.toString(), eth: formatEther(cost.totalWei), usd: usdOf(cost.totalWei, ethUsd.answer), requiredUsd: usdOf(cost.requiredWei, ethUsd.answer) },
    });
    const gasFor = async (name: string, args: readonly unknown[], fallback: bigint) => {
      const artifact = await o.hre.artifacts.readArtifact(name);
      const data = encodeDeployData({ abi: artifact.abi as Abi, bytecode: artifact.bytecode as Hex, args: args as never });
      try {
        return ((await publicClient.estimateGas({ account: deployer, data })) * 13n) / 10n;
      } catch {
        return fallback;
      }
    };
    const save = (key: keyof MainnetRecord["contracts"], address: Address, step: StepRecord, args: readonly unknown[]) => {
      c[key] = { address, ...at(step), constructorArgs: args.map(String) };
      o.save(record);
    };
    if (!c.GrabitSessionGuardNvda) {
      const args = adapterGuardArguments();
      const { address, step } = await runner.deploy("adapterGuard", "GrabitSessionGuard", args, await gasFor("GrabitSessionGuard", args, ADAPTER_GAS_FALLBACK.guard));
      save("GrabitSessionGuardNvda", address, step, args);
    }
    const nvdaGuard = getAddress(c.GrabitSessionGuardNvda!.address);
    if (!c.GrabitMorphoOracle) {
      const args = morphoOracleArguments(nvdaGuard);
      const { address, step } = await runner.deploy("morphoOracle", "GrabitMorphoOracle", args, await gasFor("GrabitMorphoOracle", args, ADAPTER_GAS_FALLBACK.morpho));
      save("GrabitMorphoOracle", address, step, args);
    }
    if (!c.GrabitGuardedAggregator) {
      const args = guardedAggregatorArguments(nvdaGuard);
      const { address, step } = await runner.deploy("guardedAggregator", "GrabitGuardedAggregator", args, await gasFor("GrabitGuardedAggregator", args, ADAPTER_GAS_FALLBACK.aggregator));
      save("GrabitGuardedAggregator", address, step, args);
    }
    if (!c.SessionAwareConsumer) {
      const args = consumerArguments(getAddress(c.GrabitSessionGuard!.address));
      const { address, step } = await runner.deploy("consumer", "SessionAwareConsumer", args, await gasFor("SessionAwareConsumer", args, ADAPTER_GAS_FALLBACK.consumer));
      save("SessionAwareConsumer", address, step, args);
    }
  }

  log("read back from the chain");
  for (const line of await checkMainnet(runner, record, publicClient)) log(`  ok    ${line}`);
  record.completedAt ??= new Date().toISOString();
  o.save(record);
  return { record, runner, preflight };
}

/** The app's fixing from the seven feeds at the latest block, as evaluateBasket makes the first one. */
export async function fixFromFeeds(fetcher: typeof fetch): Promise<NonNullable<MainnetRecord["fixing"]>> {
  const read = await readChainlinkPrices(fetcher);
  const constituents = constituentsWithAddresses();
  const evaluation = await evaluateBasket({ constituents, quotes: feedQuotes(read, constituents), previous: null, now: read.blockTime, maxQuoteAgeMinutes: 10, maxFeedAgeMs: FEED_MAX_AGE_MS });
  if (!evaluation.publishable || !evaluation.basket || !evaluation.composition || !evaluation.holdingsHash) throw new Error(`The app would not fix the basket at block ${read.blockNumber}: ${evaluation.blockers.join("; ")}`);
  const basket: Basket = evaluation.basket;
  return {
    block: read.blockNumber,
    blockTime: read.blockTime,
    inceptionNavMicros: STOCKS_PRODUCT.inceptionNavMicros.toString(),
    navPerShareMicros: evaluation.composition.navPerShareMicros,
    holdingsHash: evaluation.holdingsHash,
    holdings: basket.holdings.map(holding => {
      const stock = COINBASE_STOCKS.find(item => item.symbol === holding.symbol)!;
      const price = read.prices.find(item => item.symbol === holding.symbol)!;
      return { symbol: holding.symbol, feed: stock.feed, description: stock.description, answer: price.answer, updatedAt: price.updatedAt, unitsWad: holding.unitsWad.toString(), weightBps: holding.weightBps };
    }),
  };
}

/** Each holding's token, pinned in code by symbol (lib/stocks/constituents.ts). */
const tokenOf = (symbol: string) => getAddress(COINBASE_STOCKS.find(stock => stock.symbol === symbol)!.token);
const feedNavArguments = (fixing: NonNullable<MainnetRecord["fixing"]>) =>
  [
    fixing.holdings.map(holding => getAddress(holding.feed)), fixing.holdings.map(holding => BigInt(holding.unitsWad)), fixing.holdings.map(holding => holding.description), FEED_NAV_DESCRIPTION, MAX_FEED_AGE_SECONDS,
    getAddress(ORACLE_REGISTRY), fixing.holdings.map(holding => tokenOf(holding.symbol)),
  ] as const;
const factoryArguments = () => [INDEX_UNIVERSE.map(stock => getAddress(stock.feed)), INDEX_UNIVERSE.map(stock => stock.description)] as const;

/** Reads the contracts back and compares GrabitFeedNav with the app's arithmetic at the same block. */
export async function checkMainnet(runner: Runner, record: MainnetRecord, publicClient: PublicClient): Promise<string[]> {
  const c = record.contracts;
  const fixing = record.fixing!;
  const feedNav = getAddress(c.GrabitFeedNav!.address), guard = getAddress(c.GrabitSessionGuard!.address), factory = getAddress(c.GrabitIndexFactory!.address);
  const lines: string[] = [];
  const block = (await publicClient.getBlock()).number;
  const description = await runner.read<string>(feedNav, "GrabitFeedNav", "description", [], { blockNumber: block });
  if (description !== FEED_NAV_DESCRIPTION) throw new Error(`GrabitFeedNav describes itself as "${description}"`);
  const [, , status] = await runner.read<readonly [bigint, bigint, number, bigint, bigint]>(feedNav, "GrabitFeedNav", "navStatus", [], { blockNumber: block });
  // The NAV against the app's basketNavMicros over the same units and the feeds' answers at the same block.
  const answers = new Map<string, bigint>();
  for (const holding of fixing.holdings) {
    const [, answer] = await publicClient.readContract({ address: getAddress(holding.feed), abi: FEED_ABI, functionName: "latestRoundData", blockNumber: block });
    answers.set(holding.symbol, answer);
  }
  const basket = { holdings: fixing.holdings.map(holding => ({ symbol: holding.symbol, unitsWad: BigInt(holding.unitsWad) })) } as unknown as Basket;
  const app = basketNavMicros(basket, answers);
  if (status === 0) {
    const [, answer] = await runner.read<readonly [bigint, bigint, bigint, bigint, bigint]>(feedNav, "GrabitFeedNav", "latestRoundData", [], { blockNumber: block });
    if (answer !== app) throw new Error(`GrabitFeedNav answers ${answer}; the app's arithmetic over the same answers gives ${app}`);
    lines.push(`GrabitFeedNav ${feedNav} answers ${answer} ($${(Number(answer) / 1e8).toFixed(8)}), identical to the app's basketNavMicros at block ${block}`);
  } else {
    lines.push(`GrabitFeedNav ${feedNav} navStatus ${status} at block ${block} (${status === 10 ? "a constituent paused in the registry" : status === 11 ? "the registry unreadable" : "a feed past its maximum age"}); the app's arithmetic gives ${app}`);
  }
  const units = await Promise.all(fixing.holdings.map((_, index) => runner.read<readonly [Address, bigint]>(feedNav, "GrabitFeedNav", "constituent", [BigInt(index)])));
  units.forEach(([feed, unitsWad], index) => {
    if (getAddress(feed) !== getAddress(fixing.holdings[index].feed) || unitsWad !== BigInt(fixing.holdings[index].unitsWad)) throw new Error(`GrabitFeedNav constituent ${index} is ${feed} × ${unitsWad}`);
  });
  lines.push(`GrabitFeedNav holds the fixing's ${units.length} feeds and units (Σ units × answer / ${WAD} at 8 decimals)`);
  const registry = await runner.read<Address>(feedNav, "GrabitFeedNav", "oracleRegistry");
  if (getAddress(registry) !== getAddress(ORACLE_REGISTRY)) throw new Error(`GrabitFeedNav reads the registry ${registry}`);
  const tokens = await Promise.all(fixing.holdings.map((_, index) => runner.read<Address>(feedNav, "GrabitFeedNav", "constituentToken", [BigInt(index)])));
  tokens.forEach((token, index) => {
    if (getAddress(token) !== tokenOf(fixing.holdings[index].symbol)) throw new Error(`GrabitFeedNav constituent ${index} asks the registry about ${token}`);
  });
  lines.push(`GrabitFeedNav asks Coinbase's OracleRegistry ${registry} for each of the ${tokens.length} tokens' pause flag`);
  for (const [address, mode, name] of [[guard, SESSION_MODE.Extended, "Extended"], [getAddress(c.GrabitSessionGuardFeedHours!.address), SESSION_MODE.FeedHours, "FeedHours"]] as const) {
    const wrapped = await runner.read<Address>(address, "GrabitSessionGuard", "feed");
    if (getAddress(wrapped) !== feedNav) throw new Error(`GrabitSessionGuard ${address} wraps ${wrapped}`);
    const itsMode = await runner.read<number>(address, "GrabitSessionGuard", "mode");
    if (itsMode !== mode) throw new Error(`GrabitSessionGuard ${address} has session mode ${itsMode}, not ${name}`);
    const [state, nextOpen] = await runner.read<readonly [number, bigint, bigint]>(address, "GrabitSessionGuard", "sessionStatus");
    lines.push(`GrabitSessionGuard ${address} (${name}) wraps GrabitFeedNav; session state ${state}${nextOpen ? `, next open ${new Date(Number(nextOpen) * 1000).toISOString()}` : ""}`);
  }
  const allowed = await runner.read<readonly Address[]>(factory, "GrabitIndexFactory", "allowedFeeds");
  const expected = INDEX_UNIVERSE.map(stock => getAddress(stock.feed));
  if (allowed.length !== expected.length || allowed.some((feed, index) => getAddress(feed) !== expected[index])) throw new Error(`GrabitIndexFactory allows ${allowed.join(", ")}`);
  lines.push(`GrabitIndexFactory ${factory} allows the ${allowed.length} universe feeds`);
  if (c.GrabitIndicativeNav) {
    const indicative = getAddress(c.GrabitIndicativeNav.address);
    const itsDescription = await runner.read<string>(indicative, "GrabitIndicativeNav", "description");
    if (itsDescription !== `${FEED_NAV_DESCRIPTION} indicative (DEX TWAP)`) throw new Error(`GrabitIndicativeNav describes itself as "${itsDescription}"`);
    const itsNav = await runner.read<Address>(indicative, "GrabitIndicativeNav", "officialNav");
    const itsGuard = await runner.read<Address>(indicative, "GrabitIndicativeNav", "guard");
    if (getAddress(itsNav) !== feedNav || getAddress(itsGuard) !== guard) throw new Error(`GrabitIndicativeNav reads the NAV ${itsNav} and the guard ${itsGuard}`);
    const expectedPools = indicativeConstituents(fixing.holdings.map(holding => holding.symbol)).pools;
    for (const [index, holding] of fixing.holdings.entries()) {
      const [pool, , feed, unitsWad] = await runner.read<readonly [Address, boolean, Address, bigint]>(indicative, "GrabitIndicativeNav", "constituent", [BigInt(index)]);
      if (getAddress(pool) !== expectedPools[index] || getAddress(feed) !== getAddress(holding.feed) || unitsWad !== BigInt(holding.unitsWad)) throw new Error(`GrabitIndicativeNav constituent ${index} is ${pool} / ${feed} × ${unitsWad}`);
    }
    const [value, frozenNav, deviationBps, indicativeStatus] = await runner.read<readonly [bigint, bigint, bigint, number, bigint]>(indicative, "GrabitIndicativeNav", "indicativeStatus", [], { blockNumber: block });
    lines.push(`GrabitIndicativeNav ${indicative} ("${itsDescription}") reads the ${expectedPools.length} pinned pools over ${INDICATIVE.windowSeconds / 60} minutes: ${INDICATIVE_STATUS[indicativeStatus]}, indicative ${value} against the frozen NAV ${frozenNav} (${deviationBps} bps) at block ${block}. Indicative only, never a NAV`);
  }
  if (c.GrabitMorphoOracle && c.GrabitGuardedAggregator && c.GrabitSessionGuardNvda && c.SessionAwareConsumer) {
    const nvdaGuard = getAddress(c.GrabitSessionGuardNvda.address);
    const wrapped = await runner.read<Address>(nvdaGuard, "GrabitSessionGuard", "feed");
    if (getAddress(wrapped) !== getAddress(ADAPTER_STOCK.feed)) throw new Error(`GrabitSessionGuard (NVDA) ${nvdaGuard} wraps ${wrapped}`);
    const morpho = getAddress(c.GrabitMorphoOracle.address), aggregator = getAddress(c.GrabitGuardedAggregator.address), consumer = getAddress(c.SessionAwareConsumer.address);
    for (const [address, name] of [[morpho, "GrabitMorphoOracle"], [aggregator, "GrabitGuardedAggregator"]] as const) {
      const itsGuard = await runner.read<Address>(address, name, "guard");
      if (getAddress(itsGuard) !== nvdaGuard) throw new Error(`${name} ${address} reads the guard ${itsGuard}`);
    }
    const consumerGuard = await runner.read<Address>(consumer, "SessionAwareConsumer", "guard");
    if (getAddress(consumerGuard) !== guard) throw new Error(`SessionAwareConsumer ${consumer} reads the guard ${consumerGuard}`);
    const [open] = await runner.read<readonly [boolean, number, bigint]>(consumer, "SessionAwareConsumer", "canSettle", [], { blockNumber: block });
    lines.push(`GrabitSessionGuard (NVDA) ${nvdaGuard} wraps the Coinbase NVDA feed; GrabitMorphoOracle ${morpho} and GrabitGuardedAggregator ${aggregator} read it; SessionAwareConsumer ${consumer} reads the MAG7 guard (canSettle ${open} at block ${block})`);
  }
  return lines;
}

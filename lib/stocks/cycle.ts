/**
 * One MAG7 pricing pass inside the engine cycle: price the basket from the Coinbase NAV feeds on
 * Base mainnet, persist the composition, and publish NAV evidence through the settlement relayer.
 * Never throws into the main cycle; failures become warnings and an unpublished state the proof
 * page shows as-is.
 *
 * A record is taken only while the US equity session is open (lib/stocks/market-session.ts), every
 * feed has updated within its heartbeat, the Coinbase Tokenized Stocks API lists every constituent
 * as pinned, and the Base pools agree within 1%. Outside the session nothing is recorded, so the
 * last record passes the fund's one-hour limit and cash orders close until the session reopens.
 *
 * Base is read through the Worker's failover transport (lib/rpc/). The state and each publication
 * name the endpoint that served the feeds (`feedSource`); when that was a fallback, the rounds are
 * read again from a second endpoint and a difference stops the record (lib/stocks/feed-source.ts).
 */
import { sha256Hex } from "../engine/fixed";
import type { EngineRepository } from "../engine/repository";
import type { SettlementClient, SettlementRequest, SettlementResult } from "../engine/settlement";
import type { EngineEnv } from "../engine/types";
import {
  basketDocument,
  constituentsWithAddresses,
  deserializeBasket,
  evaluateBasket,
  serializeBasket,
  STOCKS_PRODUCT,
  type Composition,
  type Evaluation,
} from "./basket";
import { fetchStockQuotes, MAX_COOLDOWN_MS } from "./prices";
import type { ListingCacheStore, ListingRead } from "./coinbase-api";
import { FEED_MAX_AGE_MS } from "./chainlink-prices";
import { closedSessionText, marketSession, type MarketSession } from "./market-session";
import { comparePrices, formatDifference, POOL_TOLERANCE, readPoolPrices, STOCK_POOLS, type PoolPrices } from "./pool-prices";
import { parseComposition } from "./proof";
import { updateNavSeries } from "./series";
import { fundRpc, parseStoredWalletTotals, readFundTotals, STATE_WALLET_SHARES } from "./fund";
import { traceRpc } from "../rpc/failover";
import { installedRpcTransport, rpcFetch, type RpcTransport } from "../rpc/transport";
import { checkFeedSource, type FeedSource } from "./feed-source";

export const STATE_BASKET = "stocks:basket";
export const STATE_LATEST = "stocks:latest";
export const STATE_HISTORY = "stocks:history";
export const STATE_CONFIRMED = "stocks:confirmed";
export const STATE_DOCUMENT_PREFIX = "stocks:document:";
export const STATE_REBALANCE = "stocks:rebalance";
/** The pinned constituents' rows of the Coinbase API's token list, kept between list reads (lib/stocks/coinbase-api.ts). */
export const STATE_LISTING = "stocks:coinbase-listing";
const HISTORY_LIMIT = 12;
/** Publications whose outcome was unknown are asked about again, a few per cycle. */
const RECONCILE_LIMIT = 3;
/**
 * Each quote is stamped with the time of the Base block its feed was read at, so a fresh read is
 * seconds old. Ten minutes, two cycles, allows for clock differences and a lagging RPC; an older
 * block blocks the NAV, so a record's time is never more than ten minutes after the read.
 */
const DEFAULT_MAX_QUOTE_AGE_MINUTES = 10;
const COOLDOWN_TOLERANCE_MS = 60_000;

export type Publication = {
  /** The record's time on Base Sepolia: its oldest price, never later than the calculation. */
  asOf: string;
  /** When the NAV was calculated; absent on records from before this field existed. */
  calculatedAt?: string;
  navPerShareMicros: string;
  /** MAG7 outstanding when the NAV was taken: the shares the fund contract has issued to wallets on
   *  Base Sepolia. Recorded beside the NAV on Base Sepolia. (Records before 6 October 2026 also counted
   *  shares held with the retired demo balances.) */
  sharesOutstandingMicros?: string;
  /** True when the fund's share count could not be read for this record and none was read before: there is no count, and the registry's 0 for it is not one. */
  sharesUnavailable?: true;
  holdingsHash: string;
  canonical: string;
  status: SettlementResult["status"];
  txHash: string | null;
  error: string | null;
  /** Which RPC endpoint served the feeds for this record, and the second read when it was a fallback; absent when unknown. */
  feedSource?: FeedSource;
};

/** The latest quarterly (or address-change) re-fixing and its on-chain evidence. */
export type RebalanceEvidence = {
  fixedAt: string;
  effectiveAt: string;
  canonical: string;
  holdingsHash: string;
  status: SettlementResult["status"];
  txHash: string | null;
  error: string | null;
};

/**
 * One gate of a record attempt: `pass`, `block` (it stopped the record), `warn` (it could not be
 * checked and the record went on, the pools only) or `not_checked` (an earlier gate stopped the
 * attempt first). `detail` is the reason, already safe to publish.
 */
export type GateState = { state: "pass" | "block" | "warn" | "not_checked"; detail: string | null };
export type CycleGates = {
  /** The US equity session by the app's calendar. */
  session: GateState;
  /** The Coinbase NAV feeds on Base: readable, every one priced, the read fresh and inside the heartbeat. */
  feeds: GateState;
  /** The Coinbase Tokenized Stocks API: every constituent listed as pinned, the API reachable. */
  coinbaseApi: GateState;
  /** Coinbase's OracleRegistry on Base: no constituent paused, the multipliers as pinned, the registry readable. */
  oracleRegistry: GateState;
  /** The Base pools within 1% of the feed NAV. */
  pools: GateState;
  /** Whether this attempt had anything new to record (a price newer than the last record, a document the verifier accepts). */
  record: GateState;
};

const NOT_CHECKED: GateState = { state: "not_checked", detail: null };
const gate = (blockers: readonly string[]): GateState => blockers.length ? { state: "block", detail: blockers.join("; ") } : { state: "pass", detail: null };

export type LatestState = {
  evaluatedAt: string;
  retryAt?: string | null;
  status: Evaluation["status"] | "market_closed";
  /** The US equity session at evaluatedAt; absent on states from before it was recorded. */
  session?: MarketSession;
  blockers: string[];
  warnings: string[];
  composition: Composition | null;
  canonical: string | null;
  holdingsHash: string | null;
  publication: Publication | null;
  /** Each gate at this attempt; absent on states from before it was recorded. */
  gates?: CycleGates;
  /** What this attempt read from the Coinbase API (the token list from the API or the cache, and the bytes fetched). */
  listing?: ListingRead;
  /** Which RPC endpoint served the feeds in this attempt (lib/stocks/feed-source.ts); absent when unknown or nothing was read. */
  feedSource?: FeedSource;
};

export type StocksCycleResult = { navsPublished: number; settlementsQueued: number; warnings: string[] };

export function maxQuoteAgeMinutes(env: EngineEnv): number {
  const parsed = Number(env.STOCKS_MAX_QUOTE_AGE_MINUTES);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_QUOTE_AGE_MINUTES;
}

const unresolved = (status: SettlementResult["status"]) => status === "queued" || status === "submitted";

function navRequest(entry: Pick<Publication, "asOf" | "navPerShareMicros" | "holdingsHash" | "sharesOutstandingMicros">): SettlementRequest {
  return {
    entityType: "nav",
    entityId: `${STOCKS_PRODUCT.id}:${entry.asOf}`,
    action: "publish_nav",
    productId: STOCKS_PRODUCT.id,
    navPerShareMicros: entry.navPerShareMicros,
    // A retry sends the count stored with the publication, never a newer one.
    ...(entry.sharesOutstandingMicros && entry.sharesOutstandingMicros !== "0" ? { sharesOutstandingMicros: entry.sharesOutstandingMicros } : {}),
    holdingsHash: entry.holdingsHash,
    effectiveAt: entry.asOf,
  };
}

function rebalanceRequest(evidence: RebalanceEvidence): SettlementRequest {
  return {
    entityType: "rebalance",
    entityId: `${STOCKS_PRODUCT.id}:${evidence.fixedAt}`,
    action: "publish_rebalance",
    productId: STOCKS_PRODUCT.id,
    holdingsHash: evidence.holdingsHash,
    effectiveAt: evidence.effectiveAt,
  };
}

/**
 * A publication whose request timed out or hit a transient relayer error may still
 * have reached the chain. Asking again with the same idempotency key returns the
 * relayer's recorded outcome (or reconciles its transaction) without a second broadcast.
 */
async function reconcileUnresolved(repo: EngineRepository, settlementClient: SettlementClient): Promise<number> {
  let asked = 0;
  const history = JSON.parse((await repo.getState(STATE_HISTORY))?.value ?? "[]") as Publication[];
  const pending = history.filter((entry) => unresolved(entry.status)).slice(0, RECONCILE_LIMIT);
  if (pending.length > 0) {
    let confirmed = JSON.parse((await repo.getState(STATE_CONFIRMED))?.value ?? "null") as Publication | null;
    for (const entry of pending) {
      const request = navRequest(entry);
      const settlement = await settlementClient.settle(request);
      await repo.saveSettlement(request, settlement);
      asked += 1;
      entry.status = settlement.status;
      entry.txHash = settlement.txHash ?? entry.txHash;
      entry.error = settlement.error;
      await repo.setState(`${STATE_DOCUMENT_PREFIX}${entry.holdingsHash}`, JSON.stringify(entry));
      if (entry.status === "confirmed" && (!confirmed || Date.parse(entry.asOf) > Date.parse(confirmed.asOf))) {
        confirmed = entry;
        await repo.setState(STATE_CONFIRMED, JSON.stringify(entry));
      }
    }
    await repo.setState(STATE_HISTORY, JSON.stringify(history));
  }

  const rebalance = JSON.parse((await repo.getState(STATE_REBALANCE))?.value ?? "null") as RebalanceEvidence | null;
  if (rebalance && unresolved(rebalance.status)) {
    const request = rebalanceRequest(rebalance);
    const settlement = await settlementClient.settle(request);
    await repo.saveSettlement(request, settlement);
    asked += 1;
    await repo.setState(STATE_REBALANCE, JSON.stringify({ ...rebalance, status: settlement.status, txHash: settlement.txHash ?? rebalance.txHash, error: settlement.error }));
  }
  return asked;
}

/** One read of the fund's totals, bounded so a slow RPC delays the NAV publication by seconds at most. */
const readTotalsBounded = () => readFundTotals({ rpc: fundRpc({ signal: AbortSignal.timeout(10_000) }) });

/** Why a read failed, safe to store and show: one line, no URL. */
const readFailure = (error: unknown) => (error instanceof Error ? error.message : "the read failed").replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]").split("\n")[0].slice(0, 160);

/**
 * MAG7 held in wallets, as issued by the fund contract on Base Sepolia. The read is tried twice (the
 * first cycle after the deployment of 30 Nov 2026 lost its only try). When the chain still cannot be
 * read, the last value read stands in, with a warning; before any successful read there is no count:
 * `null`, never a zero, and the record says the count is unavailable (`sharesUnavailable`).
 */
async function readWalletShares(repo: EngineRepository, now: string, warnings: string[], read: () => Promise<{ sharesMicros: bigint; investors: number; block: number }> = readTotalsBounded): Promise<string | null> {
  let failure = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const totals = await read();
      await repo.setState(STATE_WALLET_SHARES, JSON.stringify({ sharesMicros: totals.sharesMicros.toString(), investors: totals.investors, block: totals.block, readAt: now }));
      return totals.sharesMicros.toString();
    } catch (error) { failure = readFailure(error); }
  }
  const last = parseStoredWalletTotals((await repo.getState(STATE_WALLET_SHARES))?.value);
  if (last) warnings.push(`${STOCKS_PRODUCT.ticker} wallet shares could not be read on Base Sepolia (${failure}); this record uses the value read at ${last.readAt}.`);
  else warnings.push(`${STOCKS_PRODUCT.ticker} wallet shares could not be read on Base Sepolia (${failure}) and none was read before: this record's share count is unavailable. The registry stores 0 for it, which is not a count.`);
  return last?.sharesMicros ?? null;
}

/** Bounded, like the wallet-share read: a slow mainnet RPC delays a record by seconds, never a cycle. */
const readPoolsBounded = (fetcher: typeof fetch = rpcFetch) => readPoolPrices((input, init) => fetcher(input, { ...init, signal: AbortSignal.timeout(8_000) }));

/**
 * The second price source. A NAV of the pinned c-tokens is recorded only if, valued at the Base
 * pools read now, it is within the tolerance; a document of other tokens has no pools to compare,
 * and an unreadable RPC leaves a warning rather than stopping the record. Pools trade 24/7 while the
 * feeds freeze, so this runs only in the session, which is the only time a record is taken.
 */
async function poolDisagreement(composition: Composition, warnings: string[], read: () => Promise<PoolPrices>): Promise<string | null> {
  if (!composition.holdings.every((holding) => STOCK_POOLS.some((pool) => pool.symbol === holding.symbol && pool.token === holding.address.toLowerCase()))) {
    warnings.push(`${STOCKS_PRODUCT.ticker} prices were not compared with the Base pools: a holding has no pinned pool.`);
    return null;
  }
  let pools: PoolPrices;
  try {
    pools = await read();
  } catch (error) {
    warnings.push(`${STOCKS_PRODUCT.ticker} prices were not compared with the Base pools: ${error instanceof Error ? error.message : "unknown error"}`);
    return null;
  }
  const comparison = comparePrices(composition, pools);
  if (!comparison) {
    warnings.push(`${STOCKS_PRODUCT.ticker} prices were not compared with the Base pools: the pools returned no price for a holding.`);
    return null;
  }
  if (comparison.agrees) return null;
  const widest = comparison.rows.reduce((a, b) => (Math.abs(b.differenceBps) > Math.abs(a.differenceBps) ? b : a));
  return `The NAV at the Base pools (block ${pools.blockNumber}) is ${formatDifference(comparison.navDifferenceBps)} from the NAV at the Coinbase NAV feeds, beyond ${POOL_TOLERANCE.navBps / 100}% (widest: ${widest.symbol} pool ${formatDifference(widest.differenceBps)})`;
}

export async function runStocksCycle(env: EngineEnv, repo: EngineRepository, settlementClient: SettlementClient, now = new Date().toISOString(), deps: { walletShares?: () => Promise<{ sharesMicros: bigint; investors: number; block: number }>; poolPrices?: () => Promise<PoolPrices>; renewLease?: () => Promise<boolean>; rpc?: RpcTransport | null; fetcher?: typeof fetch } = {}): Promise<StocksCycleResult> {
  const cycleStarted = Date.now();
  // Reconciling earlier attempts needs no prices, so it runs even outside the session or in a cooldown.
  let settlementsQueued = await reconcileUnresolved(repo, settlementClient);
  const previousLatest = JSON.parse((await repo.getState(STATE_LATEST))?.value ?? "null") as LatestState | null;
  // The feeds freeze outside the US session; a record then would settle against a frozen feed.
  const session = marketSession(now);
  if (!session.open) {
    const blocker = `${closedSessionText(session)} No NAV is recorded until then, so cash orders at the fund close once the last record is an hour old.`;
    const gates: CycleGates = { session: { state: "block", detail: closedSessionText(session) }, feeds: NOT_CHECKED, coinbaseApi: NOT_CHECKED, oracleRegistry: NOT_CHECKED, pools: NOT_CHECKED, record: NOT_CHECKED };
    const closed: LatestState = { evaluatedAt: now, retryAt: null, status: "market_closed", session, blockers: [blocker], warnings: [], composition: null, canonical: null, holdingsHash: null, publication: null, gates };
    await repo.setState(STATE_LATEST, JSON.stringify(closed));
    const warnings = [`${STOCKS_PRODUCT.ticker} not published: ${blocker}`];
    try {
      await updateNavSeries(repo, { rpcUrl: settlementClient.rpcUrl, registry: env.NAV_REGISTRY_ADDRESS, historyKey: STATE_HISTORY });
    } catch (error) {
      warnings.push(`NAV series not updated: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    return { navsPublished: 0, settlementsQueued, warnings };
  }
  const cooldownMs = previousLatest?.retryAt ? Date.parse(previousLatest.retryAt) - Date.parse(now) : 0;
  // A stored wait longer than the maximum can only come from an older, unbounded record; ignore it.
  // Cycles start a few seconds either side of each five-minute mark, so a wait that ends within the
  // next minute counts as over: a ten-minute cooldown then skips one cycle, not two.
  if (cooldownMs > COOLDOWN_TOLERANCE_MS && cooldownMs <= MAX_COOLDOWN_MS) {
    return { navsPublished: 0, settlementsQueued, warnings: [`MAG7 price provider cooldown until ${previousLatest!.retryAt}`] };
  }
  const constituents = constituentsWithAddresses();
  // The token list of the Coinbase API is kept in one state row between reads; a cycle that loses
  // the lease below may still have refreshed it, which is harmless (it holds only a list that passed).
  const listingCache: ListingCacheStore = { read: async () => (await repo.getState(STATE_LISTING))?.value ?? null, write: (value) => repo.setState(STATE_LISTING, value) };
  // The feed read is traced, so the record can say which endpoint served it; a fallback endpoint's
  // rounds must come back the same from a second one.
  const transport = deps.rpc === undefined ? installedRpcTransport() : deps.rpc;
  const trace = traceRpc(deps.fetcher ?? transport?.fetch ?? rpcFetch);
  const { quotes, warnings, blockers: gateBlockers, retryAt, feeds, sources, listing } = await fetchStockQuotes(constituents, trace.fetch, listingCache, Date.parse(now));
  const feedCheck = await checkFeedSource(feeds, trace.served, transport);
  const feedSource = feedCheck.source ? { feedSource: feedCheck.source } : {};
  warnings.push(...feedCheck.warnings);
  gateBlockers.push(...feedCheck.blockers);
  // Reconciling earlier attempts can take a minute or two, and quotes are stamped with the block
  // they were read at. The calculation happens then, so its time moves on by the whole seconds the
  // cycle has run.
  const calculatedAt = new Date(Date.parse(now) + Math.floor((Date.now() - cycleStarted) / 1000) * 1000).toISOString();
  // Waiting for prices can outlast the job lease; renew it before any write so cycles never overlap.
  if (deps.renewLease && !(await deps.renewLease())) {
    return { navsPublished: 0, settlementsQueued, warnings: [...warnings, `${STOCKS_PRODUCT.ticker} lease lost while waiting for prices; stopped before writing`] };
  }
  const previous = deserializeBasket((await repo.getState(STATE_BASKET))?.value);
  const limits = { maxQuoteAgeMinutes: maxQuoteAgeMinutes(env), maxFeedAgeMs: FEED_MAX_AGE_MS };
  const evaluation = await evaluateBasket({ constituents, quotes, previous, now: calculatedAt, ...limits });
  // Each gate's verdict, for the status page. The feeds gate is what the evaluation found (a missing,
  // stale or mistimed price), a fallback RPC's rounds that a second endpoint did not confirm, or the
  // reason Base could not be read.
  const gates: CycleGates = {
    session: { state: "pass", detail: null },
    feeds: sources.feedsError ? { state: "block", detail: `Coinbase NAV feeds on Base unreadable: ${sources.feedsError}` } : gate([...evaluation.blockers, ...feedCheck.blockers]),
    coinbaseApi: gate(sources.coinbaseApi),
    oracleRegistry: sources.feedsError ? NOT_CHECKED : gate(sources.oracleRegistry),
    pools: NOT_CHECKED,
    record: NOT_CHECKED,
  };
  // The Coinbase API gate (a constituent missing, paused, re-multiplied or re-mapped), the oracle
  // registry's on-chain pause flags and multipliers at the feeds' block, and a fallback RPC's feed
  // rounds that a second endpoint did not confirm: any of them stops the record.
  if (gateBlockers.length) {
    evaluation.publishable = false;
    evaluation.blockers.push(...gateBlockers);
  }

  // Publish only what the browser verifier will accept: the same parser runs here first.
  const recordBlockers: string[] = [];
  if (evaluation.publishable && evaluation.canonical) {
    try {
      parseComposition(evaluation.canonical);
    } catch (error) {
      evaluation.publishable = false;
      recordBlockers.push(`The composition would not pass verification: ${error instanceof Error ? error.message : "invalid document"}`);
    }
  }

  // The registry accepts only a later time than its latest record; prices no newer than that record
  // would be refused on chain, so they are not sent.
  if (evaluation.publishable && evaluation.composition) {
    const lastConfirmed = JSON.parse((await repo.getState(STATE_CONFIRMED))?.value ?? "null") as Publication | null;
    if (lastConfirmed && Math.floor(Date.parse(evaluation.composition.asOf) / 1000) <= Math.floor(Date.parse(lastConfirmed.asOf) / 1000)) {
      evaluation.publishable = false;
      recordBlockers.push("No price is newer than the last NAV record");
    }
  }
  evaluation.blockers.push(...recordBlockers);
  if (recordBlockers.length || evaluation.publishable) gates.record = gate(recordBlockers);

  if (evaluation.publishable && evaluation.composition) {
    const warned = warnings.length;
    const disagreement = await poolDisagreement(evaluation.composition, warnings, deps.poolPrices ?? (() => readPoolsBounded(deps.fetcher ?? transport?.fetch ?? rpcFetch)));
    gates.pools = disagreement ? { state: "block", detail: disagreement } : warnings.length > warned ? { state: "warn", detail: warnings.slice(warned).join("; ") } : { state: "pass", detail: null };
    if (disagreement) {
      evaluation.publishable = false;
      evaluation.blockers.push(disagreement);
    }
  }

  let navsPublished = 0;
  let publication: Publication | null = null;

  if (evaluation.publishable && evaluation.basket && evaluation.composition && evaluation.canonical && evaluation.holdingsHash) {
    await repo.setState(STATE_BASKET, serializeBasket(evaluation.basket));

    if (evaluation.rebalanced) {
      const canonical = basketDocument(evaluation.basket);
      const evidence: RebalanceEvidence = { fixedAt: evaluation.basket.fixedAt, effectiveAt: calculatedAt, canonical, holdingsHash: await sha256Hex(canonical), status: "queued", txHash: null, error: null };
      await repo.setState(STATE_REBALANCE, JSON.stringify(evidence));
      const request = rebalanceRequest(evidence);
      const settlement = await settlementClient.settle(request);
      await repo.saveSettlement(request, settlement);
      await repo.setState(STATE_REBALANCE, JSON.stringify({ ...evidence, status: settlement.status, txHash: settlement.txHash, error: settlement.error }));
      settlementsQueued += 1;
    }

    // null: the count could not be read and none was read before. The record then carries no count
    // (the registry's field stays 0) and says so, so a zero is never taken for "no shares".
    // An injected fetcher is the run's whole network (tests, a replay): the fund is read through it too, never around it.
    const injected = deps.fetcher;
    const walletShares = await readWalletShares(repo, calculatedAt, warnings, deps.walletShares ?? (injected ? () => readFundTotals({ rpc: fundRpc({ fetcher: injected, signal: AbortSignal.timeout(10_000) }) }) : undefined));
    const sharesOutstandingMicros = walletShares ?? undefined;
    const sharesUnavailable = walletShares === null ? { sharesUnavailable: true as const } : {};
    const asOf = evaluation.composition.asOf;
    const request = navRequest({ asOf, navPerShareMicros: evaluation.composition.navPerShareMicros, holdingsHash: evaluation.holdingsHash, sharesOutstandingMicros });
    // Save the exact document before sending the transaction. Even if storage
    // fails after broadcast, the on-chain hash still has a recoverable document.
    const history = JSON.parse((await repo.getState(STATE_HISTORY))?.value ?? "[]") as Publication[];
    const confirmed = history.find((entry) => entry.status === "confirmed");
    if (confirmed && !(await repo.getState(STATE_CONFIRMED))) await repo.setState(STATE_CONFIRMED, JSON.stringify(confirmed));
    const pending: Publication = { asOf, calculatedAt, navPerShareMicros: evaluation.composition.navPerShareMicros, ...(sharesOutstandingMicros === undefined ? {} : { sharesOutstandingMicros }), ...sharesUnavailable, holdingsHash: evaluation.holdingsHash, canonical: evaluation.canonical, status: "queued", txHash: null, error: null, ...feedSource };
    // Content-addressed evidence survives a lost receipt. Documents are pruned with the
    // rolling history below, except for the latest confirmed one.
    await repo.setState(`${STATE_DOCUMENT_PREFIX}${pending.holdingsHash}`, JSON.stringify(pending));
    const previousHistory = history.filter((entry) => entry.holdingsHash !== pending.holdingsHash);
    await repo.setState(STATE_HISTORY, JSON.stringify([pending, ...previousHistory].slice(0, HISTORY_LIMIT)));
    const settlement = await settlementClient.settle(request);
    await repo.saveSettlement(request, settlement);
    settlementsQueued += 1;
    if (settlement.status === "confirmed") navsPublished += 1;
    publication = { ...pending, status: settlement.status, txHash: settlement.txHash, error: settlement.error };
    if (settlement.error) warnings.push(`${STOCKS_PRODUCT.ticker} NAV publication: ${settlement.error}`);

    // The stored document carries the final outcome, so a recovered record is not shown as queued.
    await repo.setState(`${STATE_DOCUMENT_PREFIX}${publication.holdingsHash}`, JSON.stringify(publication));
    if (settlement.status === "confirmed") await repo.setState(STATE_CONFIRMED, JSON.stringify(publication));
    const nextHistory = [publication, ...previousHistory].slice(0, HISTORY_LIMIT);
    await repo.setState(STATE_HISTORY, JSON.stringify(nextHistory));
    // Keep documents for every listed publication and the confirmed one; drop the rest.
    const confirmedNow = JSON.parse((await repo.getState(STATE_CONFIRMED))?.value ?? "null") as Publication | null;
    const keep = new Set([...nextHistory.map((entry) => entry.holdingsHash), ...(confirmedNow ? [confirmedNow.holdingsHash] : [])]);
    await repo.deleteStatesWithPrefix(STATE_DOCUMENT_PREFIX, [...keep].map((hash) => `${STATE_DOCUMENT_PREFIX}${hash}`));
  } else {
    warnings.push(...evaluation.blockers.map((blocker) => `${STOCKS_PRODUCT.ticker} not published: ${blocker}`));
  }

  const latest: LatestState = {
    evaluatedAt: now,
    retryAt: retryAt ?? null,
    status: evaluation.status,
    session,
    blockers: evaluation.blockers,
    warnings,
    composition: evaluation.composition,
    canonical: evaluation.canonical,
    holdingsHash: evaluation.holdingsHash,
    publication,
    gates,
    listing,
    ...feedSource,
  };
  await repo.setState(STATE_LATEST, JSON.stringify(latest));
  // The chart series is kept apart from publication: its failure never changes a NAV result.
  try {
    await updateNavSeries(repo, { rpcUrl: settlementClient.rpcUrl, registry: env.NAV_REGISTRY_ADDRESS, historyKey: STATE_HISTORY });
  } catch (error) {
    warnings.push(`NAV series not updated: ${error instanceof Error ? error.message : "unknown error"}`);
  }
  return { navsPublished, settlementsQueued, warnings };
}

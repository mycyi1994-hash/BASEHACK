/**
 * "Is it alive right now": what /status shows and GET /api/v1/status serves. Read from the engine
 * state the scheduled jobs write (the last NAV record attempt with each gate's verdict, the cron
 * heartbeats, the settlements sent to the relayer), from the pins compiled into the app, and from two
 * live checks kept in memory for a minute (the settlement RPC and the relayer's health). A public
 * request never writes.
 *
 * Every part is LIVE, STALE (with the time it is from) or UNAVAILABLE (with the reason), and says so
 * while nothing is deployed. Nothing here is a secret: no key, no token, no RPC or relayer URL (only
 * whether one is configured), and every stored message passes `publicText`, which removes URLs.
 */
import { DEFAULT_SETTLEMENT_CHAIN } from "./chains";
import { NOT_DEPLOYED, NOT_DEPLOYED_MAINNET, deployment, isDeployed, mainnetDeployment } from "./deployment";
import { CRON_JOBS, publicText, readHeartbeats, type CronJob, type Heartbeat } from "./engine/heartbeat";
import { EngineRepository } from "./engine/repository";
import { SettlementClient } from "./engine/settlement";
import type { EngineEnv } from "./engine/types";
import { oneClickConfig } from "./oneclick/route";
import { cachedRead } from "./read-cache";
import { rpcFetch } from "./rpc/transport";
import { COINBASE_LISTING_TTL_MS } from "./stocks/coinbase-api";
import { BASE_MAINNET } from "./stocks/constituents";
import { STATE_CONFIRMED, STATE_LATEST, type CycleGates, type GateState, type LatestState, type Publication } from "./stocks/cycle";
import { closedSessionText, marketSession, type MarketSession } from "./stocks/market-session";
import { utc } from "./status-format";
import { STATE_NAV_SNAPSHOT, type NavRead } from "./stocks/nav-api";
import type { Snapshot } from "./stocks/snapshot";
import type { FeedSource } from "./stocks/feed-source";

export type State = "live" | "stale" | "unavailable";
/** The fund and the lending market use a NAV record for one hour (GrabitBasketFund.MAX_NAV_AGE). */
export const NAV_VALIDITY_MS = 3_600_000;
/** A record attempt runs every five minutes; one older than two runs and a minute is late. */
export const CYCLE_LATE_MS = 11 * 60_000;
const NO_DATABASE = "The engine database could not be read.";

/** The build's version, from the Worker vars vite.config.ts writes at build time. */
export type Version = { commit: string | null; dirty: boolean; builtAt: string | null };
export function appVersion(env: Pick<EngineEnv, "APP_COMMIT" | "APP_COMMIT_DIRTY" | "APP_BUILT_AT">): Version {
  const commit = /^[0-9a-f]{7,40}$/.test(env.APP_COMMIT ?? "") ? env.APP_COMMIT! : null;
  const builtAt = env.APP_BUILT_AT && Number.isFinite(Date.parse(env.APP_BUILT_AT)) ? env.APP_BUILT_AT : null;
  return { commit, dirty: env.APP_COMMIT_DIRTY === "true", builtAt };
}

export type GateName = keyof CycleGates;
export const GATES: readonly { id: GateName; name: string; what: string }[] = [
  { id: "session", name: "US market session", what: "Monday to Friday, 04:00 to 20:00 New York time, except NYSE holidays. Outside it nothing is recorded; the feeds themselves freeze only from Friday 20:00 to Sunday 20:00 New York, on NYSE holidays and after an early close." },
  { id: "feeds", name: "Coinbase NAV feeds on Base", what: "Every feed readable, priced, read within ten minutes and updated within 24 hours 15 minutes." },
  { id: "coinbaseApi", name: "Coinbase Tokenized Stocks API", what: `Every constituent listed as pinned and the API reachable. The feed mapping is read every cycle, the token list at most every ${COINBASE_LISTING_TTL_MS / 60_000} minutes.` },
  { id: "oracleRegistry", name: "Coinbase oracle registry on Base", what: "No constituent paused, each multiplier as pinned, read at the feeds’ block every cycle." },
  { id: "pools", name: "Base pools within 1% of the NAV", what: "The basket valued at the Aerodrome pools against the feed NAV. Pools that cannot be read leave a warning, not a block." },
  { id: "record", name: "Something new to record", what: "A price newer than the last record, in a document the browser verifier accepts." },
];

export type Outcome =
  | "recorded" | "settlement_simulated" | "settlement_pending" | "settlement_failed"
  | "market_closed" | "base_rpc" | "feed" | "coinbase_api" | "oracle_registry" | "pool_deviation" | "nothing_new" | "blocked";

const OUTCOME_TEXT: Record<Outcome, string> = {
  recorded: "A NAV record was confirmed on Base Sepolia.",
  settlement_simulated: "The NAV was computed and passed every gate, but no settlement relayer is configured, so nothing was sent to Base Sepolia.",
  settlement_pending: "The NAV passed every gate and was sent to the relayer; its confirmation is still awaited.",
  settlement_failed: "The NAV passed every gate, but the relayer refused or failed the record.",
  market_closed: "No record: the US market session is closed.",
  base_rpc: "No record: the Coinbase NAV feeds could not be read from Base.",
  feed: "No record: a NAV feed was missing, stale or mistimed.",
  coinbase_api: "No record: the Coinbase Tokenized Stocks API check did not pass.",
  oracle_registry: "No record: Coinbase’s oracle registry on Base reports a pause or a changed multiplier, or could not be read.",
  pool_deviation: "No record: the Base pools are more than 1% from the feed NAV.",
  nothing_new: "No record: no price is newer than the last record.",
  blocked: "No record.",
};

/** What the last attempt came to, from its publication and its gates (older states without gates are read from their text). */
export function cycleOutcome(latest: Pick<LatestState, "status" | "blockers" | "publication" | "gates">): Outcome {
  const publication = latest.publication;
  if (publication) return publication.status === "confirmed" ? "recorded" : publication.status === "simulated" ? "settlement_simulated" : publication.status === "failed" ? "settlement_failed" : "settlement_pending";
  if (latest.status === "market_closed") return "market_closed";
  const gates = latest.gates;
  if (gates) {
    if (gates.session.state === "block") return "market_closed";
    if (gates.feeds.state === "block") return /unreadable/.test(gates.feeds.detail ?? "") ? "base_rpc" : "feed";
    if (gates.coinbaseApi.state === "block") return "coinbase_api";
    if (gates.oracleRegistry.state === "block") return "oracle_registry";
    if (gates.pools.state === "block") return "pool_deviation";
    if (gates.record.state === "block") return "nothing_new";
    return "blocked";
  }
  const text = latest.blockers.join(" ");
  if (/Coinbase Tokenized Stocks API/.test(text)) return "coinbase_api";
  if (/oracle registry/.test(text)) return "oracle_registry";
  if (/Base pools/.test(text)) return "pool_deviation";
  if (/No price is newer/.test(text)) return "nothing_new";
  if (/No live price/.test(text)) return "base_rpc";
  return latest.blockers.length ? "feed" : "blocked";
}

export type GateReport = { id: GateName; name: string; what: string; state: GateState["state"]; detail: string | null; asOf: string | null; current: boolean };
export type CronReport = { job: CronJob; cron: string; what: string; state: State; ok: boolean | null; lastRunAt: string | null; ageSeconds: number | null; outcome: string | null; reason: string | null };
export type PinReport = { name: string; contract: string; address: string | null };

export type StatusReport = {
  generatedAt: string;
  version: Version & { state: State; reason: string | null };
  session: MarketSession & { text: string };
  /** The last NAV record: from the registry on Base Sepolia as the once-a-minute snapshot read it, else from this server's log of confirmed records. */
  nav: { state: State; reason: string | null; source: "registry-snapshot" | "confirmed-log" | null; effectiveAt: string | null; ageSeconds: number | null; perShareMicros: string | null; transactionHash: string | null; readAt: string | null; usableForOrders: boolean };
  /** The last record attempt of the five-minute job. */
  cycle: {
    state: State; reason: string | null; evaluatedAt: string | null; ageSeconds: number | null;
    outcome: Outcome | null; outcomeText: string | null; blockers: string[]; warnings: string[]; retryAt: string | null;
    publication: { status: Publication["status"]; asOf: string; transactionHash: string | null; error: string | null } | null;
    /** What the attempt read from the Coinbase API: the token list from the API or the cache, and the JSON bytes fetched. */
    coinbaseApi: { tokenList: "api" | "cache" | "unread"; tokenListReadAt: string | null; bytes: number } | null;
  };
  gates: GateReport[];
  crons: CronReport[];
  settlement: {
    chain: { name: string; chainId: number };
    /** `host` is the endpoint that answered: a public host, or "private:<provider's domain>" for a configured one (never its URL). */
    rpc: { state: State; reason: string | null; custom: boolean; host: string | null; blockNumber: string | null; checkedAt: string | null };
    relayer: { state: State; reason: string | null; configured: boolean; ready: boolean | null; signerConfigured: boolean | null; checkedAt: string | null };
    /** Settlements this server sent to the relayer, from its own table. */
    log: { state: State; reason: string | null; pending: number | null; last: { status: string; action: string; at: string; error: string | null } | null };
  };
  /** Where prices are read from; `feedSource` is which endpoints served the last attempt's feed read (lib/stocks/feed-source.ts). */
  pricing: { chain: { name: string; chainId: number }; rpc: string; custom: boolean; feedSource: FeedSource | null };
  deployment: {
    baseSepolia: { state: State; reason: string | null; filled: number; total: number; pins: PinReport[] };
    baseMainnet: { state: State; reason: string | null; filled: number; total: number; pins: PinReport[] };
  };
  features: { oneClickBuy: boolean; gasSponsorship: boolean; builderCode: boolean };
  database: { state: State; reason: string | null };
};

const age = (now: number, iso: string | null | undefined) => (iso && Number.isFinite(Date.parse(iso)) ? Math.max(0, Math.round((now - Date.parse(iso)) / 1000)) : null);
const parse = <T,>(raw: string | null | undefined): T | null => { if (!raw) return null; try { return JSON.parse(raw) as T; } catch { return null; } };

const SEPOLIA_PINS: readonly { name: string; contract: string; address: () => string | null }[] = [
  { name: "registry", contract: "GrabitNavRegistry", address: () => deployment().registry },
  { name: "dollar", contract: "GrabitDemoDollar (dUSD)", address: () => deployment().dollar },
  { name: "fund", contract: "GrabitBasketFund (MAG7)", address: () => deployment().fund },
  { name: "feed", contract: "GrabitNavFeed", address: () => deployment().feed },
  { name: "sessionGuard", contract: "GrabitSessionGuard", address: () => deployment().sessionGuard },
  { name: "pool", contract: "GrabitMag7Pool", address: () => deployment().pool },
  { name: "arbitrage", contract: "GrabitNavArbitrage", address: () => deployment().arbitrage },
  { name: "lending", contract: "GrabitLendingMarket", address: () => deployment().lending },
  { name: "callDesk", contract: "GrabitCallDesk", address: () => deployment().callDesk },
  { name: "putDesk", contract: "GrabitPutDesk", address: () => deployment().putDesk },
  { name: "v4Pool", contract: "GrabitRwaLiquidityHook (Uniswap v4)", address: () => deployment().v4Pool?.hook ?? null },
  { name: "rangePool", contract: "GrabitRangeLiquidityHook (Uniswap v4)", address: () => deployment().rangePool?.hook ?? null },
];
const MAINNET_PINS: readonly { name: string; contract: string; address: () => string | null }[] = [
  { name: "sessionGuard", contract: "GrabitSessionGuard (US trading hours)", address: () => mainnetDeployment().sessionGuard },
  { name: "sessionGuardFeedHours", contract: "GrabitSessionGuard (feed hours)", address: () => mainnetDeployment().sessionGuardFeedHours },
  { name: "indexFactory", contract: "GrabitIndexFactory", address: () => mainnetDeployment().indexFactory },
];

function pins(list: typeof SEPOLIA_PINS, none: string): StatusReport["deployment"]["baseSepolia"] {
  const rows = list.map(pin => ({ name: pin.name, contract: pin.contract, address: pin.address() }));
  const filled = rows.filter(row => row.address !== null).length;
  return { state: filled === rows.length ? "live" : "unavailable", reason: filled === rows.length ? null : filled === 0 ? `${none}.` : `${rows.length - filled} of ${rows.length} contracts are not deployed yet.`, filled, total: rows.length, pins: rows };
}

export type StatusInputs = {
  now: number;
  env: Partial<EngineEnv>;
  /** Null when the database could not be read at all. */
  stored: {
    latest: LatestState | null;
    confirmed: Publication | null;
    navSnapshot: Snapshot<NavRead> | null;
    heartbeats: Record<CronJob, Heartbeat | null>;
    settlements: { pending: number; recent: Record<string, unknown>[] };
  } | null;
  /** The settlement RPC and relayer checks, with when each was made; null when not made. */
  rpc: { connected: boolean; blockNumber: string | null; error: string | null; host?: string | null; checkedAt: number } | null;
  relayer: { reachable: boolean; ready: boolean; signerConfigured: boolean | null; checkedAt: number } | null;
};

/** The report from what was read; pure, so every state is tested without a database or a network. */
export function buildStatus(input: StatusInputs): StatusReport {
  const { now, env, stored } = input;
  const iso = (ms: number) => new Date(ms).toISOString();
  const session = marketSession(now);
  const version = appVersion(env);
  const registryDeployed = isDeployed("registry");

  // The last NAV record.
  let nav: StatusReport["nav"] = { state: "unavailable", reason: null, source: null, effectiveAt: null, ageSeconds: null, perShareMicros: null, transactionHash: null, readAt: null, usableForOrders: false };
  const snapshot = stored?.navSnapshot ?? null;
  const record = snapshot?.body?.record?.effectiveAt ? snapshot.body : null;
  if (!registryDeployed) nav.reason = `${NOT_DEPLOYED}: there is no registry to hold a record.`;
  else if (!stored) nav.reason = NO_DATABASE;
  else if (record) {
    nav = { ...nav, source: "registry-snapshot", effectiveAt: record.record.effectiveAt, perShareMicros: record.record.navPerShareMicros, transactionHash: record.transactionHash, readAt: iso(snapshot!.readAt) };
  } else if (stored.confirmed) {
    nav = { ...nav, source: "confirmed-log", effectiveAt: stored.confirmed.asOf, perShareMicros: stored.confirmed.navPerShareMicros, transactionHash: stored.confirmed.txHash };
  } else nav.reason = "No NAV record has been confirmed yet.";
  if (nav.effectiveAt) {
    nav.ageSeconds = age(now, nav.effectiveAt);
    nav.usableForOrders = now < Date.parse(nav.effectiveAt) + NAV_VALIDITY_MS;
    nav.state = nav.usableForOrders ? "live" : "stale";
    if (!nav.usableForOrders) nav.reason = session.open ? "The last record is more than an hour old, so the fund and the lending market refuse it until the next record." : "The last record is more than an hour old: no record is taken while the US market is closed.";
  }

  // The last record attempt.
  const latest = stored?.latest ?? null;
  let cycle: StatusReport["cycle"] = { state: "unavailable", reason: stored ? "No NAV record attempt has been stored on this deployment yet." : NO_DATABASE, evaluatedAt: null, ageSeconds: null, outcome: null, outcomeText: null, blockers: [], warnings: [], retryAt: null, publication: null, coinbaseApi: null };
  if (latest && Number.isFinite(Date.parse(latest.evaluatedAt))) {
    const outcome = cycleOutcome(latest);
    const late = now - Date.parse(latest.evaluatedAt) > CYCLE_LATE_MS;
    cycle = {
      state: late ? "stale" : "live", reason: late ? "The five-minute job has not stored an attempt for over eleven minutes." : null,
      evaluatedAt: latest.evaluatedAt, ageSeconds: age(now, latest.evaluatedAt), outcome, outcomeText: OUTCOME_TEXT[outcome],
      blockers: latest.blockers.map(text => publicText(text, 400)), warnings: latest.warnings.map(text => publicText(text, 400)), retryAt: latest.retryAt ?? null,
      publication: latest.publication ? { status: latest.publication.status, asOf: latest.publication.asOf, transactionHash: latest.publication.txHash, error: latest.publication.error ? publicText(latest.publication.error) : null } : null,
      coinbaseApi: latest.listing ?? null,
    };
  }

  // Each gate: the session now, the others as the last attempt found them.
  const current = cycle.state === "live";
  const gates: GateReport[] = GATES.map(({ id, name, what }) => {
    if (id === "session") return { id, name, what, state: session.open ? "pass" : "block", detail: session.open ? (session.closesAt ? `Open until ${utc(session.closesAt)}.` : "Open.") : closedSessionText(session, utc), asOf: iso(now), current: true };
    const recorded = latest?.gates?.[id];
    if (!recorded) return { id, name, what, state: "not_checked", detail: latest ? "The last stored attempt predates per-gate verdicts." : "No attempt has been stored yet.", asOf: latest?.evaluatedAt ?? null, current: false };
    return { id, name, what, state: recorded.state, detail: recorded.detail ? publicText(recorded.detail, 400) : null, asOf: latest!.evaluatedAt, current };
  });

  // Cron heartbeats.
  const crons: CronReport[] = CRON_JOBS.map(({ job, cron, what, everyMs }) => {
    const beat = stored?.heartbeats[job] ?? null;
    if (!beat) return { job, cron, what, state: "unavailable", ok: null, lastRunAt: null, ageSeconds: null, outcome: null, reason: stored ? "No run of this job has been recorded on this deployment yet." : NO_DATABASE };
    const late = now - Date.parse(beat.finishedAt) > 2 * everyMs + 60_000;
    return { job, cron, what, state: late ? "stale" : "live", ok: beat.ok, lastRunAt: beat.finishedAt, ageSeconds: age(now, beat.finishedAt), outcome: beat.outcome, reason: late ? "This job has not run on schedule." : beat.ok ? null : "The last run failed." };
  });

  // Settlement: the RPC, the relayer, and this server's log of what it sent.
  const relayerConfigured = Boolean(env.SETTLEMENT_RELAYER_URL && env.SETTLEMENT_RELAYER_TOKEN);
  // Whether a private endpoint is configured (lib/rpc/server.ts); only that, never the endpoint.
  const sepoliaCustom = Boolean(env.BASE_SEPOLIA_RPC_URL || env.SETTLEMENT_RPC_URL);
  const mainnetCustom = Boolean(env.BASE_MAINNET_RPC_URL);
  const rpc: StatusReport["settlement"]["rpc"] = input.rpc
    ? { state: input.rpc.connected ? "live" : "unavailable", reason: input.rpc.connected ? null : publicText(input.rpc.error ?? "Settlement RPC is unreachable or returned an error"), custom: sepoliaCustom, host: input.rpc.host ? publicText(input.rpc.host, 120) : null, blockNumber: input.rpc.blockNumber, checkedAt: iso(input.rpc.checkedAt) }
    : { state: "unavailable", reason: "Base Sepolia was not checked.", custom: sepoliaCustom, host: null, blockNumber: null, checkedAt: null };
  const relayer: StatusReport["settlement"]["relayer"] = !relayerConfigured
    ? { state: "unavailable", reason: "No settlement relayer is configured: a NAV that passes every gate is computed and kept, and nothing is sent to Base Sepolia.", configured: false, ready: null, signerConfigured: null, checkedAt: null }
    : !input.relayer ? { state: "unavailable", reason: "The relayer was not checked.", configured: true, ready: null, signerConfigured: null, checkedAt: null }
    : { state: input.relayer.reachable && input.relayer.ready ? "live" : "unavailable", reason: !input.relayer.reachable ? "The relayer did not answer its health check." : input.relayer.ready ? null : "The relayer answered, but reports it is not ready.", configured: true, ready: input.relayer.ready, signerConfigured: input.relayer.signerConfigured, checkedAt: iso(input.relayer.checkedAt) };
  const last = stored?.settlements.recent[0] ?? null;
  const log: StatusReport["settlement"]["log"] = !stored ? { state: "unavailable", reason: NO_DATABASE, pending: null, last: null }
    : { state: last ? "live" : "unavailable", reason: last ? null : "No settlement has been sent yet.", pending: stored.settlements.pending, last: last ? { status: String(last.status), action: String(last.action), at: `${String(last.updated_at).replace(" ", "T")}Z`.replace(/ZZ$/, "Z"), error: last.error ? publicText(last.error) : null } : null };

  const config = oneClickConfig(env);
  return {
    generatedAt: iso(now),
    version: { ...version, state: version.commit ? "live" : "unavailable", reason: version.commit ? (version.dirty ? "Built from a working tree with uncommitted changes." : null) : "This build carries no commit (it was not built from a git checkout)." },
    session: { ...session, text: session.open ? `The US stock market session is open${session.closesAt ? ` until ${utc(session.closesAt)}` : ""}.` : closedSessionText(session, utc) },
    nav, cycle, gates, crons,
    settlement: { chain: { name: DEFAULT_SETTLEMENT_CHAIN.name, chainId: DEFAULT_SETTLEMENT_CHAIN.chainId }, rpc, relayer, log },
    pricing: { chain: { name: BASE_MAINNET.name, chainId: BASE_MAINNET.chainId }, rpc: mainnetCustom ? "a configured private RPC first, then public RPCs" : "public Base RPCs", custom: mainnetCustom, feedSource: latest?.feedSource ?? null },
    deployment: { baseSepolia: pins(SEPOLIA_PINS, NOT_DEPLOYED), baseMainnet: pins(MAINNET_PINS, NOT_DEPLOYED_MAINNET) },
    features: { oneClickBuy: config.enabled, gasSponsorship: Boolean(env.CDP_PAYMASTER_URL), builderCode: Boolean(env.BASE_BUILDER_CODE) },
    database: stored ? { state: "live", reason: null } : { state: "unavailable", reason: NO_DATABASE },
  };
}

/** The relayer's unauthenticated health route: whether it answers, is ready and has a signer. Never throws. */
export async function relayerHealth(env: Partial<EngineEnv>, fetcher: typeof fetch = rpcFetch): Promise<{ reachable: boolean; ready: boolean; signerConfigured: boolean | null }> {
  try {
    const response = await fetcher(`${env.SETTLEMENT_RELAYER_URL!.replace(/\/$/, "")}/v1/health`, { signal: AbortSignal.timeout(8_000) });
    const body = await response.json().catch(() => null) as { ready?: unknown; signerConfigured?: unknown } | null;
    return { reachable: true, ready: response.ok && body?.ready === true, signerConfigured: typeof body?.signerConfigured === "boolean" ? body.signerConfigured : null };
  } catch {
    return { reachable: false, ready: false, signerConfigured: null };
  }
}

/** How long the two live checks are kept in this isolate, and how long the whole report is. */
const LIVE_CHECK_MS = 60_000;
export const STATUS_FRESH_MS = 10_000;

/** Reads everything and builds the report. Reads only; never throws. */
export async function readStatus(env: Partial<EngineEnv>, now: () => number = Date.now): Promise<StatusReport> {
  let stored: StatusInputs["stored"] = null;
  if (env.DB) {
    try {
      const repo = new EngineRepository(env.DB);
      const [latest, confirmed, navSnapshot, heartbeats, settlements] = await Promise.all([
        repo.getState(STATE_LATEST), repo.getState(STATE_CONFIRMED), repo.getState(STATE_NAV_SNAPSHOT), readHeartbeats({ DB: env.DB }), repo.settlementStatus(),
      ]);
      stored = { latest: parse<LatestState>(latest?.value), confirmed: parse<Publication>(confirmed?.value), navSnapshot: parse<Snapshot<NavRead>>(navSnapshot?.value), heartbeats, settlements };
    } catch (error) {
      console.error("Basegate status: the engine database could not be read", publicText(error));
    }
  }
  const check = async <T,>(key: string, read: () => Promise<T>) => {
    try { const kept = await cachedRead(key, read, { freshMs: LIVE_CHECK_MS, staleMs: LIVE_CHECK_MS, now }); return { value: kept.value, checkedAt: kept.readAt }; } catch { return null; }
  };
  const relayerConfigured = Boolean(env.SETTLEMENT_RELAYER_URL && env.SETTLEMENT_RELAYER_TOKEN);
  const [rpc, relayer] = await Promise.all([
    check("status:rpc", () => new SettlementClient(env as EngineEnv).health()),
    relayerConfigured ? check("status:relayer", () => relayerHealth(env)) : Promise.resolve(null),
  ]);
  return buildStatus({
    now: now(), env, stored,
    rpc: rpc ? { connected: rpc.value.connected, blockNumber: rpc.value.blockNumber, error: rpc.value.error, host: rpc.value.rpcHost, checkedAt: rpc.checkedAt } : null,
    relayer: relayer ? { ...relayer.value, checkedAt: relayer.checkedAt } : null,
  });
}

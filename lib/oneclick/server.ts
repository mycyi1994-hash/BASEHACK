/**
 * POST /api/one-click/quote: the server's own check of a one-click order before a wallet is asked
 * to sign anything. The page quotes in the browser for the preview; this quotes again from Base, adds
 * the Coinbase Tokenized Stocks API check (a paused or changed token stops the order), and applies the
 * caps on the server: `ONE_CLICK_MAX_USD` per order and `ONE_CLICK_DAILY_USD` per wallet per UTC day,
 * counted in D1 when an order is prepared for signing. The US geoblock (451) runs before this, in the
 * Worker and the route.
 *
 * `intent: "preview"` returns the quote and its blockers; `intent: "sign"` also needs the attestation
 * and returns the calls to send. Signing is enabled by the owner's decision of 29 Nov 2026
 * (`ONE_CLICK_BUY_ENABLED` is "true" in vite.config.ts); with the var at anything else it is refused
 * with 403 `one_click_disabled`. The day's cap is enforced here, on the server: the order is added to
 * the wallet's UTC-day total in D1 before the calls are returned, and taken back off and refused when
 * that total would pass `ONE_CLICK_DAILY_USD`; the browser's own count is only a convenience. It never
 * sends anything: the visitor's wallet does.
 *
 * Base is read through the Worker's own RPC endpoint or Base's public one; when neither answers,
 * through two third-party networks that must agree on every read (`readServerQuote`).
 */
import { sha256Hex } from "../engine/fixed";
import { RpcDisagreement, agreeingFetch } from "../rpc/agreement";
import { traceRpc } from "../rpc/failover";
import { agreementPair, hasPrivateEndpoint } from "../rpc/server";
import { installedRpcTransport, rpcFetch, type RpcTransport } from "../rpc/transport";
import { BASE_MAINNET } from "../stocks/constituents";
import { coinbaseListingGate } from "../stocks/coinbase-api";
import { readBasketQuote, quoteTotals, type BasketQuote } from "./quote";
import { ONE_CLICK_DISABLED, basketLegs, buyCalls, capProblem, legJson, orderDeadline, type LegTarget, type OneClickConfig } from "./route";

type D1 = { prepare(query: string): { bind(...values: unknown[]): { first<T>(): Promise<T | null>; run(): Promise<unknown> } } };

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export type QuoteBody = { target?: unknown; usd?: unknown; address?: unknown; attested?: unknown; intent?: unknown };

/** A target from the request: MAG7, or an index with its holdings' symbols and weights (checked against the pinned pools). */
export function parseTarget(value: unknown): LegTarget | null {
  const record = value as { kind?: unknown; address?: unknown; holdings?: unknown } | null;
  if (record?.kind === "mag7") return { kind: "mag7" };
  if (record?.kind !== "index" || typeof record.address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(record.address) || !Array.isArray(record.holdings) || record.holdings.length > 10) return null;
  const holdings = record.holdings.map(entry => entry as { symbol?: unknown; weightBps?: unknown });
  if (!holdings.every(entry => (typeof entry.symbol === "string" || entry.symbol === null) && Number.isInteger(entry.weightBps) && (entry.weightBps as number) > 0 && (entry.weightBps as number) <= 10_000)) return null;
  return { kind: "index", address: record.address.toLowerCase(), holdings: holdings.map(entry => ({ symbol: entry.symbol as string | null, weightBps: entry.weightBps as number })) };
}

export type QuoteDeps = {
  db: D1 | null | undefined;
  config: OneClickConfig;
  visitor: string;
  now: Date;
  /** Reads Base and quotes (readBasketQuote); replaced in tests with fixture quotes. */
  quote?: (input: Parameters<typeof readBasketQuote>[0]) => Promise<ServerQuote>;
  /** The Coinbase API gate (coinbaseListingGate); replaced in tests. */
  listing?: () => Promise<{ blockers: string[] }>;
  perVisitorPerMinute?: number;
};

async function bump(db: D1, key: string, at: string, by: bigint = 1n): Promise<bigint> {
  await db.prepare("INSERT INTO engine_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + CAST(excluded.value AS INTEGER) AS TEXT), updated_at = excluded.updated_at").bind(key, by.toString(), at).run();
  return BigInt((await db.prepare("SELECT value FROM engine_state WHERE key = ?").bind(key).first<{ value: string }>())?.value ?? "0");
}
const read = async (db: D1, key: string) => BigInt((await db.prepare("SELECT value FROM engine_state WHERE key = ?").bind(key).first<{ value: string }>())?.value ?? "0");

/** How the server's quote reached Base: its own endpoint(s), or two third-party networks that agreed. */
export type QuoteSource = { mode: "own" | "agreement"; hosts: string[] };
export type ServerQuote = BasketQuote & { source?: QuoteSource };

/** Base's own RPC without the readers' pause-and-retry: a rate limit there moves straight on to the agreement read. */
const once = (fetcher: typeof fetch): typeof fetch => async (input, init) => {
  const response = await fetcher(input, init);
  return response.status === 429 ? new Response(await response.text(), { status: 503, headers: response.headers }) : response;
};

/**
 * The server's quote sets the minimum each swap must return, so how Base is read is part of the
 * one-click gates (AGENTS.md, "One-click basket buy"; the owner's delegated decision of 1 Dec 2026):
 *
 *   1. With a private endpoint (the secret BASE_MAINNET_RPC_URL): that endpoint, then Base's own
 *      public RPC, and nothing else. This is the read as it was, and the way to tighten back.
 *   2. Without one: Base's own public RPC alone.
 *   3. When that refuses the Worker (it limits Cloudflare's shared addresses): the pinned public
 *      fallbacks, **only under the two-endpoint agreement rule** (lib/rpc/agreement.ts): every read
 *      of the quote, at one block number, from two endpoints on different networks (bloXroute and a
 *      Pocket gateway, never two Pocket gateways), with the same block hash and byte-identical
 *      feed, pool, fee, quoter and registry answers. Any difference, a read that is not pinned to a
 *      block, or only one network answering, and Base "could not be read": nothing is prepared.
 *
 * The visitor's own browser still rebuilds the calls from its own read of Base's RPC and simulates
 * them before the wallet is asked (lib/oneclick/send.ts); none of that changed.
 */
export async function readServerQuote(input: Parameters<typeof readBasketQuote>[0], transport: RpcTransport | null = installedRpcTransport(), log: (line: string) => void = line => console.warn(line)): Promise<ServerQuote> {
  if (input.fetcher || !transport) return readBasketQuote({ ...input, fetcher: input.fetcher ?? rpcFetch });
  const chainId = BASE_MAINNET.chainId;
  const own = traceRpc(transport.own(chainId));
  const ownSource = (): QuoteSource => ({ mode: "own", hosts: own.served.map(entry => entry.host) });
  if (hasPrivateEndpoint(transport, chainId)) return { ...await readBasketQuote({ ...input, fetcher: own.fetch }), source: ownSource() };
  let refusal: unknown;
  try {
    return { ...await readBasketQuote({ ...input, fetcher: once(own.fetch) }), source: ownSource() };
  } catch (error) { refusal = error; }
  const pair = agreementPair(transport, chainId);
  if (!pair) throw refusal;
  const agreement = agreeingFetch(pair[0], pair[1]);
  let quote: BasketQuote;
  try {
    quote = await readBasketQuote({ ...input, fetcher: agreement.fetch });
  } catch (error) {
    log(`One-click quote: no agreement read (${error instanceof Error ? error.message : "unavailable"})`);
    throw error;
  }
  // The block the quote stands on must be one whose hash both networks returned.
  if (!agreement.blocks.has(`0x${quote.blockNumber.toString(16)}`)) throw new RpcDisagreement(`Block ${quote.blockNumber} was not confirmed by two RPC networks.`);
  log(`One-click quote: Base's own RPC refused; ${pair[0].network} and ${pair[1].network} agreed on ${agreement.compared()} reads at block ${quote.blockNumber}`);
  return { ...quote, source: { mode: "agreement", hosts: agreement.hosts() } };
}

export function quoteJson(quote: ServerQuote) {
  const totals = quoteTotals(quote);
  return {
    blockNumber: quote.blockNumber, blockTime: quote.blockTime, session: quote.session, totalMicros: quote.totalMicros.toString(), slippageBps: quote.slippageBps,
    legs: quote.legs.map(legJson), routerChecked: quote.routerChecked, blockers: quote.blockers,
    totals: { paidMicros: totals.paidMicros.toString(), navValueMicros: totals.navValueMicros.toString(), worstImpactBps: totals.worstImpactBps },
    // Which RPC endpoint(s) served the server's read, as labels: "own", or two networks that agreed.
    ...(quote.source ? { rpc: quote.source } : {}),
  };
}

export async function oneClickQuote(body: QuoteBody, deps: QuoteDeps): Promise<Response> {
  const { db, config, now } = deps;
  if (!db) return json({ error: "One-click quotes are unavailable here.", code: "unavailable" }, 503);
  const at = now.toISOString();
  const minute = at.slice(0, 16);
  const visitorKey = `oneclick:visitor:${minute}:${(await sha256Hex(`${minute}:${deps.visitor}`)).slice(0, 32)}`;
  if (await bump(db, visitorKey, at) > BigInt(deps.perVisitorPerMinute ?? 10)) return json({ error: "Too many quotes. Try again in a minute.", code: "rate_limited" }, 429);

  const intent = body.intent === "sign" ? "sign" : "preview";
  const target = parseTarget(body.target);
  if (!target) return json({ error: "Choose MAG7 or an index to buy.", code: "bad_target" }, 400);
  const legs = basketLegs(target);
  if ("problem" in legs) return json({ error: legs.problem, code: "not_buyable" }, 409);
  if (typeof body.usd !== "number" || !Number.isFinite(body.usd) || body.usd <= 0) return json({ error: "Enter an amount in US dollars.", code: "bad_amount" }, 400);
  const totalMicros = BigInt(Math.round(body.usd * 100) * 10_000);
  const address = typeof body.address === "string" && /^0x[0-9a-fA-F]{40}$/.test(body.address) ? body.address.toLowerCase() : null;
  if (intent === "sign" && !address) return json({ error: "Connect a wallet first.", code: "bad_address" }, 400);
  if (intent === "sign" && body.attested !== true) return json({ error: "Confirm that you are not a U.S. person and not in the United States first.", code: "attestation_required" }, 403);

  const day = at.slice(0, 10);
  const walletKey = address ? `oneclick:wallet:${day}:${address}` : null;
  const spent = walletKey ? await read(db, walletKey) : 0n;
  const cap = capProblem(totalMicros, spent, config);
  if (cap) return json({ error: cap, code: "cap" }, 409);

  let listing: { blockers: string[] };
  try { listing = await (deps.listing ?? (() => coinbaseListingGate()))(); } catch { listing = { blockers: ["Coinbase Tokenized Stocks API unavailable; nothing is prepared until it answers"] }; }
  let quote: ServerQuote;
  try {
    quote = await (deps.quote ?? readServerQuote)({ legs: legs.legs, totalMicros, slippageBps: config.maxSlippageBps, now: now.getTime(), listingBlockers: listing.blockers });
  } catch (error) {
    return json({ error: `Base could not be read: ${(error instanceof Error ? error.message : "unavailable").replace(/\.+$/, "")}.`, code: "unavailable" }, 503);
  }
  const preview = quoteJson(quote);
  if (intent === "preview") return json({ intent, enabled: config.enabled, quote: preview });
  if (!config.enabled) return json({ error: `${ONE_CLICK_DISABLED}.`, code: "one_click_disabled", quote: preview }, 403);
  if (quote.blockers.length) return json({ error: quote.blockers[0], code: "gated", quote: preview }, 409);
  // Counted when prepared for signing: a wallet cannot prepare more than its day's cap.
  const total = await bump(db, walletKey!, at, totalMicros);
  if (total > BigInt(Math.round(config.dailyUsd * 1_000_000))) {
    await bump(db, walletKey!, at, -totalMicros);
    return json({ error: capProblem(totalMicros, total - totalMicros, config) ?? "Over today's limit.", code: "cap" }, 409);
  }
  const deadline = orderDeadline(quote.blockTime);
  return json({ intent, enabled: true, quote: preview, deadline: deadline.toString(), calls: buyCalls(address!, quote.legs, deadline) });
}

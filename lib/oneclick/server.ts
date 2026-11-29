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
 * Base is read through the Worker's own RPC endpoint or Base's public one only (`readOwnQuote`).
 */
import { sha256Hex } from "../engine/fixed";
import { installedRpcTransport, rpcFetch } from "../rpc/transport";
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
  quote?: typeof readBasketQuote;
  /** The Coinbase API gate (coinbaseListingGate); replaced in tests. */
  listing?: () => Promise<{ blockers: string[] }>;
  perVisitorPerMinute?: number;
};

async function bump(db: D1, key: string, at: string, by: bigint = 1n): Promise<bigint> {
  await db.prepare("INSERT INTO engine_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + CAST(excluded.value AS INTEGER) AS TEXT), updated_at = excluded.updated_at").bind(key, by.toString(), at).run();
  return BigInt((await db.prepare("SELECT value FROM engine_state WHERE key = ?").bind(key).first<{ value: string }>())?.value ?? "0");
}
const read = async (db: D1, key: string) => BigInt((await db.prepare("SELECT value FROM engine_state WHERE key = ?").bind(key).first<{ value: string }>())?.value ?? "0");

/**
 * The server's quote sets the minimum each swap must return, so it is read only through the
 * operator's own endpoint (the secret BASE_MAINNET_RPC_URL) or Base's own public RPC, never through
 * a third-party fallback of the Worker's list (lib/rpc/server.ts). When neither answers, Base "could
 * not be read" and nothing is prepared.
 */
const readOwnQuote: typeof readBasketQuote = input => readBasketQuote({ ...input, fetcher: input.fetcher ?? installedRpcTransport()?.own(BASE_MAINNET.chainId) ?? rpcFetch });

export function quoteJson(quote: BasketQuote) {
  const totals = quoteTotals(quote);
  return {
    blockNumber: quote.blockNumber, blockTime: quote.blockTime, session: quote.session, totalMicros: quote.totalMicros.toString(), slippageBps: quote.slippageBps,
    legs: quote.legs.map(legJson), routerChecked: quote.routerChecked, blockers: quote.blockers,
    totals: { paidMicros: totals.paidMicros.toString(), navValueMicros: totals.navValueMicros.toString(), worstImpactBps: totals.worstImpactBps },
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
  let quote: BasketQuote;
  try {
    quote = await (deps.quote ?? readOwnQuote)({ legs: legs.legs, totalMicros, slippageBps: config.maxSlippageBps, now: now.getTime(), listingBlockers: listing.blockers });
  } catch (error) {
    return json({ error: `Base could not be read: ${error instanceof Error ? error.message : "unavailable"}.`, code: "unavailable" }, 503);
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

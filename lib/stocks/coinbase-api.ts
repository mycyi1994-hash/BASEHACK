/**
 * Coinbase's Tokenized Stocks API, public and keyless: the token list (multiplier, decimals, any
 * paused features) and the token → NAV feed mapping. A pricing cycle stops the record if a
 * constituent is missing, paused, has another multiplier or decimals than pinned, or maps to another
 * feed than pinned.
 *
 * Load (measured 29 Nov 2026, fixtures/base-tokenized-stocks/api-load-probe.json). The token list is
 * one page of 435 tokens at page_size 500: 1,036,343 bytes of JSON (about 60 KB gzipped on the wire),
 * of which the gate uses seven rows. The API offers nothing smaller that carries the gate's fields:
 * `GET /metadata/{ticker}` (2,278 bytes for AAPLc) has the address, name, symbol, image, prospectus,
 * description and ISIN but no multiplier, decimals or pause; `GET /total-supply/{address}` is a bare
 * number; the list ignores every filter tried (symbol, ticker, contract_address, fields) and answers
 * its first 100 tokens; no response carries an ETag or Last-Modified, `If-None-Match` and
 * `If-Modified-Since` get a full 200, and HEAD is 404. So the publisher (`publisherListingGate`)
 * keeps the list but reads it at most once every COINBASE_LISTING_TTL_MS, storing the pinned
 * constituents' rows, and reads the NAV-feed mapping (1,862 bytes) every cycle. What can change
 * between two list reads is covered on chain every cycle, at the feeds' block
 * (lib/stocks/oracle-registry.ts): each token's pause flag and its multiplier against the pin.
 * `coinbaseListingGate`, which reads both endpoints every time, is unchanged and is what the
 * one-click buy's server check uses.
 *
 * Responses recorded in fixtures/base-tokenized-stocks/. Pagination: request `page_size` (at most
 * 500) and `page_token`; the response carries `next_page_token` until the last page. No token
 * carried a `paused_features` field on 28 Nov 2026; an absent field or an empty list counts as not
 * paused, anything else as paused.
 */
import { COINBASE_STOCKS, CTOKEN_DECIMALS, type CoinbaseStock } from "./constituents";

export const COINBASE_API_URL = "https://api.coinbase.com/v1/tokenized-stocks";
export const COINBASE_PAGE_SIZE = 500;
/** 435 tokens fit one page today; more than this many pages means something is wrong. */
const MAX_PAGES = 10;

/**
 * The gate. While true, a cycle in which the API cannot be read records nothing (fail closed).
 * Set it to false to let an unreachable API pass with a warning; a reachable API that reports a
 * pause, a changed multiplier or a missing token blocks the record either way.
 */
export const COINBASE_API_FAIL_CLOSED = true;

export type ListedToken = { contract_address: string; symbol: string; decimals: number; multiplier: number | string; paused_features?: unknown };
export type NavFeedMapping = { contract_address: string; nav_feed_address: string };
export type CoinbaseListing = { tokens: ListedToken[]; navFeeds: NavFeedMapping[] };

export class CoinbaseApiError extends Error {
  readonly retryAt: string | null;
  constructor(message: string, retryAt: string | null = null) { super(message); this.retryAt = retryAt; }
}

/** Bounds on how long a rate limit pauses pricing. */
export const RATE_LIMIT_COOLDOWN_MS = 2 * 60_000;
export const MAX_COOLDOWN_MS = 60 * 60_000;

/** The provider's Retry-After in milliseconds, as seconds or a date; 0 when absent or invalid. */
function retryAfterMs(response: Response): number {
  const header = response.headers.get("Retry-After");
  if (!header) return 0;
  const value = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(value) && value > 0 ? value : 0;
}

async function getJson(url: string, fetcher: typeof fetch): Promise<{ body: unknown; bytes: number }> {
  const response = await fetcher(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (response.status === 429) {
    await response.body?.cancel();
    // Honour the provider's wait within bounds: never more than an hour, and two minutes without one.
    const waitMs = Math.min(Math.max(RATE_LIMIT_COOLDOWN_MS, retryAfterMs(response)), MAX_COOLDOWN_MS);
    throw new CoinbaseApiError(`HTTP 429: rate limited; waiting ${Math.round(waitMs / 60_000)} minutes before retry`, new Date(Date.now() + waitMs).toISOString());
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new CoinbaseApiError(`HTTP ${response.status}`);
  }
  const text = await response.text();
  return { body: JSON.parse(text) as unknown, bytes: text.length };
}

/** Reads every page of the token list; `bytes` is the size of the JSON read. Throws CoinbaseApiError on any failure. */
export async function readTokenList(fetcher: typeof fetch = fetch): Promise<{ tokens: ListedToken[]; bytes: number }> {
  const tokens: ListedToken[] = [];
  let bytes = 0;
  let pageToken: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query: string = `page_size=${COINBASE_PAGE_SIZE}${pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ""}`;
    const read = await getJson(`${COINBASE_API_URL}?${query}`, fetcher);
    const body = read.body as { tokens?: unknown; next_page_token?: unknown };
    if (!body || !Array.isArray(body.tokens)) throw new CoinbaseApiError("the token list has no tokens array");
    tokens.push(...body.tokens as ListedToken[]);
    bytes += read.bytes;
    if (typeof body.next_page_token !== "string" || !body.next_page_token) return { tokens, bytes };
    pageToken = body.next_page_token;
  }
  throw new CoinbaseApiError(`the token list ran past ${MAX_PAGES} pages`);
}

/** Reads the token → NAV feed mapping. Throws CoinbaseApiError on any failure. */
export async function readNavFeeds(fetcher: typeof fetch = fetch): Promise<{ navFeeds: NavFeedMapping[]; bytes: number }> {
  const read = await getJson(`${COINBASE_API_URL}/nav-feeds`, fetcher);
  const body = read.body as { nav_feeds?: unknown };
  if (!body || !Array.isArray(body.nav_feeds)) throw new CoinbaseApiError("the NAV-feed list has no nav_feeds array");
  return { navFeeds: body.nav_feeds as NavFeedMapping[], bytes: read.bytes };
}

/** Reads every page of the token list and the NAV-feed mapping. Throws CoinbaseApiError on any failure. */
export async function readCoinbaseListing(fetcher: typeof fetch = fetch): Promise<CoinbaseListing> {
  const [list, feeds] = await Promise.all([readTokenList(fetcher), readNavFeeds(fetcher)]);
  return { tokens: list.tokens, navFeeds: feeds.navFeeds };
}

const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/** Why the listing does not match the pinned constituents; empty when every one is listed as pinned. */
export function listingBlockers(listing: CoinbaseListing, stocks: readonly CoinbaseStock[] = COINBASE_STOCKS): string[] {
  const blockers: string[] = [];
  for (const stock of stocks) {
    const token = listing.tokens.find(item => same(item?.contract_address, stock.token));
    if (!token) { blockers.push(`${stock.symbol} is not in Coinbase's token list`); continue; }
    if (token.symbol !== stock.symbol) blockers.push(`${stock.symbol}'s token is listed as ${String(token.symbol)}`);
    const paused = token.paused_features;
    if (paused !== undefined && paused !== null && !(Array.isArray(paused) && paused.length === 0)) {
      blockers.push(`${stock.symbol} has paused features: ${Array.isArray(paused) ? paused.map(String).join(", ") : JSON.stringify(paused)}`);
    }
    if (String(token.multiplier) !== stock.multiplier) blockers.push(`${stock.symbol}'s multiplier is ${String(token.multiplier)}, not the pinned ${stock.multiplier}`);
    if (token.decimals !== CTOKEN_DECIMALS) blockers.push(`${stock.symbol} is listed with ${String(token.decimals)} decimals, not ${CTOKEN_DECIMALS}`);
    const mapping = listing.navFeeds.filter(item => same(item?.contract_address, stock.token));
    if (mapping.length === 0) blockers.push(`${stock.symbol} has no NAV feed in Coinbase's mapping`);
    else if (mapping.length > 1 || !same(mapping[0].nav_feed_address, stock.feed)) blockers.push(`${stock.symbol}'s NAV feed in Coinbase's mapping is not the pinned ${stock.feed}`);
  }
  return blockers;
}

export type ListingGate = { blockers: string[]; warnings: string[]; retryAt: string | null };

/**
 * The publication gate on the Coinbase API: blockers stop the record. An unreadable API is a
 * blocker while COINBASE_API_FAIL_CLOSED is true and a warning otherwise.
 */
export async function coinbaseListingGate(fetcher: typeof fetch = fetch, failClosed: boolean = COINBASE_API_FAIL_CLOSED): Promise<ListingGate> {
  let listing: CoinbaseListing;
  try {
    listing = await readCoinbaseListing(fetcher);
  } catch (error) {
    const message = `Coinbase Tokenized Stocks API unavailable (${error instanceof Error ? error.message : "unknown error"})`;
    const retryAt = error instanceof CoinbaseApiError ? error.retryAt : null;
    return failClosed ? { blockers: [`${message}; nothing is recorded until it answers`], warnings: [], retryAt } : { blockers: [], warnings: [`${message}; recorded without the listing check`], retryAt };
  }
  return { blockers: listingBlockers(listing).map(blocker => `Coinbase Tokenized Stocks API: ${blocker}`), warnings: [], retryAt: null };
}

/* ------------------------------------------------------------------ the publisher's gate, with the token list cached */

/** How long the publisher reuses a token list it read. The NAV-feed mapping and the on-chain flags are read every cycle. */
export const COINBASE_LISTING_TTL_MS = 30 * 60_000;

/** Where the publisher keeps the pinned constituents' rows between list reads (one D1 `engine_state` row). */
export type ListingCacheStore = { read(): Promise<string | null>; write(value: string): Promise<void> };

type CachedList = { version: 1; fetchedAt: string; pins: string; tokens: ListedToken[] };

/** What a cycle read from the API: where the token rows came from, when that list was read, and the JSON bytes fetched this cycle. */
export type ListingRead = { tokenList: "api" | "cache" | "unread"; tokenListReadAt: string | null; bytes: number };

/** The pins the cached rows were checked against: a change to any pin makes the cache unusable. */
const pinsOf = (stocks: readonly CoinbaseStock[]) => stocks.map(stock => `${stock.token}:${stock.symbol}:${stock.multiplier}:${stock.feed}`).join("|");

/** The rows of the pinned constituents, with only the fields the gate reads. */
function pinnedRows(tokens: readonly ListedToken[], stocks: readonly CoinbaseStock[]): ListedToken[] {
  return tokens.filter(token => stocks.some(stock => same(token?.contract_address, stock.token))).map(token => ({
    contract_address: token.contract_address, symbol: token.symbol, decimals: token.decimals, multiplier: token.multiplier,
    ...(token.paused_features !== undefined ? { paused_features: token.paused_features } : {}),
  }));
}

/** The cached rows when they are usable: read without error, of this version and these pins, and younger than the limit. */
async function cachedRows(cache: ListingCacheStore, now: number, ttlMs: number, stocks: readonly CoinbaseStock[]): Promise<CachedList | null> {
  try {
    const raw = await cache.read();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedList> | null;
    if (!parsed || parsed.version !== 1 || parsed.pins !== pinsOf(stocks) || !Array.isArray(parsed.tokens) || typeof parsed.fetchedAt !== "string") return null;
    const age = now - Date.parse(parsed.fetchedAt);
    // A time in the future (a clock that moved) is not trusted either.
    return age >= 0 && age < ttlMs ? parsed as CachedList : null;
  } catch {
    return null;
  }
}

/**
 * The publisher's gate on the Coinbase API. Same verdicts and the same fail-closed rule as
 * `coinbaseListingGate`, with one difference in how the token list is obtained: a list read less
 * than `ttlMs` ago is reused from `cache` (the pinned constituents' rows only). The NAV-feed mapping
 * is read from the API every cycle.
 *
 * - No usable cache (none, expired, unreadable, or written for other pins): the list is read from
 *   the API. If that fails, the gate blocks (fail closed); an expired list is never used instead.
 * - A reused list that would block (with this cycle's mapping) is read again from the API before
 *   the verdict, so a block is never the cache's alone.
 * - Only a list that passes is stored; one that blocks clears the cache, so the next cycle reads the
 *   API again.
 * - A cache that cannot be read or written never blocks and never passes anything: the list is
 *   read from the API.
 */
export async function publisherListingGate(
  fetcher: typeof fetch = fetch,
  cache: ListingCacheStore | null = null,
  options: { now?: number; ttlMs?: number; failClosed?: boolean; stocks?: readonly CoinbaseStock[] } = {},
): Promise<ListingGate & { read: ListingRead }> {
  const now = options.now ?? Date.now();
  const stocks = options.stocks ?? COINBASE_STOCKS;
  const failClosed = options.failClosed ?? COINBASE_API_FAIL_CLOSED;
  const read: ListingRead = { tokenList: "unread", tokenListReadAt: null, bytes: 0 };
  const store = async (value: string) => { try { await cache?.write(value); } catch { /* the cache is an optimisation */ } };
  try {
    const cached = cache ? await cachedRows(cache, now, options.ttlMs ?? COINBASE_LISTING_TTL_MS, stocks) : null;
    const fromApi = async () => {
      const list = await readTokenList(fetcher);
      read.bytes += list.bytes;
      read.tokenList = "api";
      read.tokenListReadAt = new Date(now).toISOString();
      return pinnedRows(list.tokens, stocks);
    };
    const [firstRows, feeds] = await Promise.all([cached ? Promise.resolve(cached.tokens) : fromApi(), readNavFeeds(fetcher)]);
    read.bytes += feeds.bytes;
    let rows = firstRows;
    if (cached) { read.tokenList = "cache"; read.tokenListReadAt = cached.fetchedAt; }
    let blockers = listingBlockers({ tokens: rows, navFeeds: feeds.navFeeds }, stocks);
    if (cached && blockers.length) {
      rows = await fromApi();
      blockers = listingBlockers({ tokens: rows, navFeeds: feeds.navFeeds }, stocks);
    }
    if (read.tokenList === "api") {
      await store(blockers.length ? "" : JSON.stringify({ version: 1, fetchedAt: read.tokenListReadAt!, pins: pinsOf(stocks), tokens: rows } satisfies CachedList));
    }
    return { blockers: blockers.map(blocker => `Coinbase Tokenized Stocks API: ${blocker}`), warnings: [], retryAt: null, read };
  } catch (error) {
    const message = `Coinbase Tokenized Stocks API unavailable (${error instanceof Error ? error.message : "unknown error"})`;
    const retryAt = error instanceof CoinbaseApiError ? error.retryAt : null;
    return failClosed ? { blockers: [`${message}; nothing is recorded until it answers`], warnings: [], retryAt, read } : { blockers: [], warnings: [`${message}; recorded without the listing check`], retryAt, read };
  }
}

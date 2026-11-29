/**
 * Coinbase's Tokenized Stocks API, public and keyless: the token list (multiplier, decimals, any
 * paused features) and the token → NAV feed mapping. Every pricing cycle reads both and stops the
 * record if a constituent is missing, paused, has another multiplier or decimals than pinned, or
 * maps to another feed than pinned. Both requests run every cycle (one listing page of 435 tokens
 * at page_size 500, plus 14 feed mappings): a changed mapping must stop the very next record, and
 * two small public requests per five minutes are well inside any documented use.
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

async function getJson(url: string, fetcher: typeof fetch): Promise<unknown> {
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
  return response.json();
}

/** Reads every page of the token list and the NAV-feed mapping. Throws CoinbaseApiError on any failure. */
export async function readCoinbaseListing(fetcher: typeof fetch = fetch): Promise<CoinbaseListing> {
  const listTokens = async () => {
    const tokens: ListedToken[] = [];
    let pageToken: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query: string = `page_size=${COINBASE_PAGE_SIZE}${pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ""}`;
      const body = await getJson(`${COINBASE_API_URL}?${query}`, fetcher) as { tokens?: unknown; next_page_token?: unknown };
      if (!body || !Array.isArray(body.tokens)) throw new CoinbaseApiError("the token list has no tokens array");
      tokens.push(...body.tokens as ListedToken[]);
      if (typeof body.next_page_token !== "string" || !body.next_page_token) return tokens;
      pageToken = body.next_page_token;
    }
    throw new CoinbaseApiError(`the token list ran past ${MAX_PAGES} pages`);
  };
  const listFeeds = async () => {
    const body = await getJson(`${COINBASE_API_URL}/nav-feeds`, fetcher) as { nav_feeds?: unknown };
    if (!body || !Array.isArray(body.nav_feeds)) throw new CoinbaseApiError("the NAV-feed list has no nav_feeds array");
    return body.nav_feeds as NavFeedMapping[];
  };
  const [tokens, navFeeds] = await Promise.all([listTokens(), listFeeds()]);
  return { tokens, navFeeds };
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

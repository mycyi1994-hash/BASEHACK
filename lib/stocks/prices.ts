/**
 * Live constituent prices for one pricing pass: the Coinbase Chainlink NAV feeds on Base mainnet
 * (lib/stocks/chainlink-prices.ts), gated by Coinbase's Tokenized Stocks API
 * (lib/stocks/coinbase-api.ts) and by each token's pause flag and multiplier in Coinbase's oracle
 * registry on Base, read at the feeds' block (lib/stocks/oracle-registry.ts). No key and no signature: all are public.
 *
 * Time semantics. A feed updates only on a 0.5% move or a 24-hour heartbeat, so its `updatedAt` is
 * often hours old during a quiet session. Stamping each price with `updatedAt` would make the record
 * as old as its oldest feed and past the fund's one-hour limit almost every time. Each quote is
 * therefore stamped with the time of the Base block it was read at: the feed's answer is the price
 * as of that block. The feed's own `updatedAt` travels with the quote into the document
 * (`feedUpdatedAt`), where the publisher and the browser both check it is within the heartbeat.
 */
import { CHAINLINK_FEEDS, readChainlinkPrices, type ChainlinkPrices } from "./chainlink-prices";
import { MAX_COOLDOWN_MS, publisherListingGate, type ListingCacheStore, type ListingRead } from "./coinbase-api";
import { COINBASE_STOCKS } from "./constituents";
import { oracleRegistryGate, type OracleRegistryRead } from "./oracle-registry";
import type { Quote } from "./basket";
import { rpcFetch } from "../rpc/transport";

export { MAX_COOLDOWN_MS };
export const PRICE_SOURCE = "coinbase-chainlink-nav-feed-base";

export type QuoteResult = {
  quotes: Map<string, Quote>;
  /** Reasons not to record that are not about a single price: the Coinbase API gate and the oracle registry's pause flags. */
  blockers: string[];
  warnings: string[];
  retryAt?: string;
  feeds: ChainlinkPrices | null;
  /** The registry's parameters at the feeds' block; null when the feeds or the registry could not be read. */
  registry: OracleRegistryRead | null;
  /** The same blockers by source, for the status page: the Coinbase API, the oracle registry, and why the feeds could not be read (or null). */
  sources: { coinbaseApi: string[]; oracleRegistry: string[]; feedsError: string | null };
  /** What this pass read from the Coinbase API: the token list from the API or from the publisher's cache, and the bytes fetched. */
  listing: ListingRead;
};

/** Turns a feed read into quotes for the pinned constituents among `constituents`. */
export function feedQuotes(read: ChainlinkPrices, constituents: Array<{ symbol: string; address: string | null }>): Map<string, Quote> {
  const quotes = new Map<string, Quote>();
  for (const constituent of constituents) {
    const price = read.prices.find(item => item.symbol === constituent.symbol);
    const stock = COINBASE_STOCKS.find(item => item.symbol === constituent.symbol);
    if (!price || !stock) continue;
    quotes.set(constituent.symbol, {
      symbol: constituent.symbol,
      // The pinned token, so a constituent configured with any other address is refused by evaluateBasket.
      address: price.token,
      priceMicros: BigInt(price.priceMicros),
      time: read.blockTime,
      source: PRICE_SOURCE,
      feed: price.feed,
      feedUpdatedAt: price.updatedAt,
      multiplier: stock.multiplier,
    });
  }
  return quotes;
}

/**
 * Reads the feeds and the Coinbase API together; never throws. With `listingCache` (the publisher
 * passes its D1 row) the token list is read from the API at most once per COINBASE_LISTING_TTL_MS;
 * the NAV-feed mapping, the feeds and the oracle registry's pause flag and multiplier are read every time.
 */
export async function fetchStockQuotes(constituents: Array<{ symbol: string; address: string | null }>, fetcher: typeof fetch = rpcFetch, listingCache: ListingCacheStore | null = null, now: number = Date.now()): Promise<QuoteResult> {
  const unpinned = constituents.filter(constituent => !CHAINLINK_FEEDS.some(feed => feed.symbol === constituent.symbol)).map(constituent => constituent.symbol);
  const [gate, feeds] = await Promise.all([
    publisherListingGate(fetcher, listingCache, { now }),
    readChainlinkPrices(fetcher).then(read => ({ read, error: null as string | null }), (error: unknown) => ({ read: null, error: error instanceof Error ? error.message : "unknown error" })),
  ]);
  const warnings = [...gate.warnings];
  if (unpinned.length) warnings.push(`No pinned NAV feed for ${unpinned.join(", ")}`);
  if (feeds.error) warnings.push(`Coinbase NAV feeds on Base unreadable: ${feeds.error}`);
  // The on-chain pause flag and multiplier of every pinned constituent, at the block the feeds were read at.
  const pinned = COINBASE_STOCKS.filter(stock => constituents.some(constituent => constituent.symbol === stock.symbol));
  const registry = feeds.read && pinned.length ? await oracleRegistryGate(feeds.read.blockNumber, fetcher, pinned) : { blockers: [], read: null };
  return {
    quotes: feeds.read ? feedQuotes(feeds.read, constituents) : new Map(),
    blockers: [...gate.blockers, ...registry.blockers],
    warnings,
    ...(gate.retryAt ? { retryAt: gate.retryAt } : {}),
    feeds: feeds.read,
    registry: registry.read,
    sources: { coinbaseApi: gate.blockers, oracleRegistry: registry.blockers, feedsError: feeds.error },
    listing: gate.read,
  };
}

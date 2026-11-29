/**
 * The primary price: Coinbase's Chainlink NAV feeds on Base mainnet (8453), one per constituent.
 * Each feed publishes the token's reference value (the underlying share price × the token's
 * multiplier), so a token's price is the feed's answer as it stands. Feeds update on a 0.5% move or
 * a 24-hour heartbeat during US market hours and hold their last value outside them.
 *
 * The publisher reads them to price every record; the browser reads them again from the public RPC
 * to compare a record with the feeds as they are now. Nothing here needs a key.
 */
import type { Composition } from "./basket";
import { BASE_MAINNET, COINBASE_STOCKS } from "./constituents";
import { batch, blockTimeOf, decodeSymbol, headBlock, hex, quantity, type Call } from "./mainnet";
import { POOL_TOLERANCE } from "./pool-prices";
import { rpcFetch } from "../rpc/transport";

export const CHAINLINK_CHAIN = BASE_MAINNET;

/**
 * Pinned in code with each feed's description and checked on chain at every read: the feed must
 * describe itself as "Coinbase <TICKER>" and answer in 8 decimals.
 */
export const CHAINLINK_FEEDS = COINBASE_STOCKS.map(stock => ({ symbol: stock.symbol, token: stock.token, feed: stock.feed, description: stock.description }));

export const FEED_DECIMALS = 8;
/** Answers carry 8 decimals; the repository counts dollars in micros (6). */
const ANSWER_PER_MICRO = 10n ** BigInt(FEED_DECIMALS - 6);

/**
 * How old a feed's last update may be before a record is refused: the 24-hour heartbeat plus 15
 * minutes for the update to land. Outside the US session the feeds freeze, and no record is taken
 * then at all (lib/stocks/market-session.ts).
 */
export const FEED_MAX_AGE_MS = (24 * 60 + 15) * 60_000;

const DESCRIPTION = "0x7284e416";
const DECIMALS = "0x313ce567";
const LATEST_ROUND_DATA = "0xfeaf968c";

export type ChainlinkPrice = { symbol: string; token: string; feed: string; description: string; roundId: string; answer: string; priceMicros: string; updatedAt: string };
export type ChainlinkPrices = { blockNumber: number; blockTime: string; prices: ChainlinkPrice[] };

/**
 * Decodes `latestRoundData()`: (roundId, answer, startedAt, updatedAt, answeredInRound). Throws when
 * there is no round or the answer is not a positive price.
 */
export function decodeRound(value: unknown, symbol: string): { roundId: bigint; answer: bigint; updatedAt: number } {
  const data = hex(value).slice(2);
  if (data.length < 320) throw new Error(`The ${symbol} feed returned no round.`);
  const answer = BigInt(`0x${data.slice(64, 128)}`);
  // int256: a set top bit is a negative answer, which no share price can be.
  if (answer <= 0n || answer >= 1n << 255n) throw new Error(`The ${symbol} feed returned no price.`);
  const updatedAt = Number(BigInt(`0x${data.slice(192, 256)}`));
  if (!updatedAt) throw new Error(`The ${symbol} feed returned no update time.`);
  return { roundId: BigInt(`0x${data.slice(0, 64)}`), answer, updatedAt };
}

/** An 8-decimal answer in micro-dollars, truncated. */
export const answerToMicros = (answer: bigint) => answer / ANSWER_PER_MICRO;

/** Reads every feed at one block, after confirming the chain and each feed's description and decimals. */
export async function readChainlinkPrices(fetcher: typeof fetch = rpcFetch): Promise<ChainlinkPrices> {
  return readFeedPrices(CHAINLINK_FEEDS, fetcher);
}

/** Reads any pinned feeds at one block, after confirming the chain and each feed's description and decimals. */
export async function readFeedPrices(feeds: readonly { symbol: string; token: string; feed: string; description: string }[], fetcher: typeof fetch = rpcFetch): Promise<ChainlinkPrices> {
  const head = await headBlock(fetcher);
  const call = (to: string, data: string): Call => ({ method: "eth_call", params: [{ to, data }, head.tag] });
  const calls: Call[] = [{ method: "eth_getBlockByNumber", params: [head.tag, false] }];
  for (const entry of feeds) calls.push(call(entry.feed, DESCRIPTION), call(entry.feed, DECIMALS), call(entry.feed, LATEST_ROUND_DATA));
  const results = await batch(calls, fetcher);
  const blockTime = blockTimeOf(results[0]);
  const prices = feeds.map((entry, index) => {
    const [description, decimals, round] = results.slice(1 + index * 3, 4 + index * 3);
    if (decodeSymbol(description) !== entry.description) throw new Error(`The ${entry.symbol} feed no longer describes itself as ${entry.description}.`);
    if (quantity(decimals) !== BigInt(FEED_DECIMALS)) throw new Error(`The ${entry.symbol} feed no longer has 8 decimals.`);
    const { roundId, answer, updatedAt } = decodeRound(round, entry.symbol);
    return { symbol: entry.symbol, token: entry.token, feed: entry.feed, description: entry.description, roundId: roundId.toString(), answer: answer.toString(), priceMicros: answerToMicros(answer).toString(), updatedAt: new Date(updatedAt * 1000).toISOString() };
  });
  return { blockNumber: Number(head.number), blockTime, prices };
}

export type ChainlinkComparison = {
  rows: { symbol: string; recordedMicros: string; chainlinkMicros: string; differenceBps: number; updatedAt: string }[];
  /** Holdings with no pinned feed, left out of the comparison. */
  uncovered: string[];
  /** The compared holdings' share of the recorded NAV, in basis points. */
  coveredWeightBps: number;
  /** The compared holdings' recorded value per share, and the same units at the feeds' current answers. */
  recordedMicros: string;
  chainlinkMicros: string;
  differenceBps: number;
  agrees: boolean;
};

const WAD = 10n ** 18n;
const bps = (other: bigint, recorded: bigint) => Number(((other - recorded) * 1_000_000n) / recorded) / 100;

/**
 * Values the holdings at the recorded prices and at the feeds' answers now, with the NAV's rounding,
 * and compares the two within the same 1% as the pools. A record taken from these feeds matches them
 * exactly until a feed moves. Returns null when no holding is a pinned token at its pinned address.
 */
export function compareChainlink(composition: Pick<Composition, "holdings" | "navPerShareMicros">, prices: Pick<ChainlinkPrices, "prices">): ChainlinkComparison | null {
  const nav = BigInt(composition.navPerShareMicros);
  if (nav <= 0n) return null;
  const rows: ChainlinkComparison["rows"] = [];
  const uncovered: string[] = [];
  let recorded = 0n;
  let chainlink = 0n;
  for (const holding of composition.holdings) {
    const entry = CHAINLINK_FEEDS.find(feed => feed.symbol === holding.symbol && feed.token === holding.address.toLowerCase());
    const price = entry ? prices.prices.find(item => item.symbol === entry.symbol) : undefined;
    const recordedPrice = BigInt(holding.priceMicros);
    if (!price || recordedPrice <= 0n) { uncovered.push(holding.symbol); continue; }
    const feedPrice = BigInt(price.priceMicros);
    recorded += (BigInt(holding.unitsWad) * recordedPrice) / WAD;
    chainlink += (BigInt(holding.unitsWad) * feedPrice) / WAD;
    rows.push({ symbol: holding.symbol, recordedMicros: holding.priceMicros, chainlinkMicros: price.priceMicros, differenceBps: bps(feedPrice, recordedPrice), updatedAt: price.updatedAt });
  }
  if (!rows.length || recorded <= 0n) return null;
  const differenceBps = bps(chainlink, recorded);
  return {
    rows, uncovered, coveredWeightBps: Number((recorded * 10_000n) / nav),
    recordedMicros: recorded.toString(), chainlinkMicros: chainlink.toString(),
    differenceBps, agrees: Math.abs(differenceBps) <= POOL_TOLERANCE.navBps,
  };
}

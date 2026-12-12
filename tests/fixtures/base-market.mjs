/**
 * A stand-in for Base mainnet and Coinbase's Tokenized Stocks API, built from the responses recorded
 * in fixtures/base-tokenized-stocks/ (28 Nov 2026). `baseMarket()` returns a fetch that answers:
 *
 *   - https://mainnet.base.org JSON-RPC batches: the NAV feeds, the c-tokens and the Slipstream pools;
 *   - GET https://api.coinbase.com/v1/tokenized-stocks[?…] and /nav-feeds;
 *   - anything else (Base Sepolia, the relayer) with HTTP 404, unless `other` answers it.
 *
 * Every option changes one thing, so a test says exactly what it breaks.
 */
import { readFileSync } from "node:fs";
import { COINBASE_STOCKS } from "../../lib/stocks/constituents.ts";
import { USDC, STOCK_POOLS, POOL_FACTORY } from "../../lib/stocks/pool-prices.ts";
import { COINBASE_API_URL } from "../../lib/stocks/coinbase-api.ts";
import { ORACLE_REGISTRY, GET_ORACLE_PARAMS } from "../../lib/stocks/oracle-registry.ts";

const dir = new URL("../../fixtures/base-tokenized-stocks/", import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, dir), "utf8"));

/**
 * Corporate actions since the 28 Nov 2026 recordings: each is a real recording of one constituent's
 * changed multiplier (scripts/corporate-action-record.mjs), applied over the older responses so they
 * show what the API and the registry return now. Only that token's multiplier changes.
 */
export const CORPORATE_ACTIONS = ["corporate-action-MSFTc-2026-12-11.json"].map(read);
/** The API's token list with each recorded corporate action applied. */
export function withCorporateActions(list) {
  for (const action of CORPORATE_ACTIONS) {
    const row = list.tokens.find((token) => token.symbol === action.symbol);
    if (row) row.multiplier = action.api.row.multiplier;
  }
  return list;
}
/** An oracle registry recording with each corporate action's answers in place of the older ones. */
export function registryWithCorporateActions(recording) {
  for (const action of CORPORATE_ACTIONS) for (const call of action.registry.calls) {
    const older = recording.calls.find((entry) => entry.label === call.label);
    if (older) { older.response = { ...older.response, result: call.response.result }; older.decoded = call.decoded; }
  }
  return recording;
}

export const LIST = withCorporateActions(read("list.json"));
export const NAV_FEEDS = read("nav-feeds.json");
export const FEEDS_READ = read("chainlink-feeds-read.json");
export const POOLS_READ = read("pools-onchain-read.json");
export const REGISTRY_READ = registryWithCorporateActions(read("oracle-registry-read.json"));
/** Each constituent's multiplier as Coinbase's oracle registry returned it on Base (WAD). */
export const REGISTRY_MULTIPLIERS = Object.fromEntries(REGISTRY_READ.calls.filter((call) => call.label.endsWith("registry.getOracleParams(token)")).map((call) => [call.label.split(" ")[0], BigInt(call.decoded.multiplierWad)]));

/** Feed answers recorded on 28 Nov 2026, as 8-decimal integers. */
export const ANSWERS = Object.fromEntries(FEEDS_READ.feeds.filter((feed) => COINBASE_STOCKS.some((stock) => stock.symbol === feed.symbol)).map((feed) => [feed.symbol, BigInt(Math.round(feed.answer * 1e8))]));
export const UPDATED_AT = Object.fromEntries(FEEDS_READ.feeds.map((feed) => [feed.symbol, feed.updatedAt]));
/** The recorded slot0 sqrtPriceX96 of each pinned pool. */
export const SQRT_PRICES = Object.fromEntries(POOLS_READ.pools.map((pool) => [pool.symbol, BigInt(`0x${pool.slot0.slice(2, 66)}`)]));

export const word = (value) => (typeof value === "string" ? value.toLowerCase().replace(/^0x/, "") : BigInt.asUintN(256, BigInt(value)).toString(16)).padStart(64, "0");
export const abiString = (text) => {
  const bytes = Buffer.from(text, "utf8").toString("hex");
  return `0x${word(32)}${word(bytes.length / 2)}${bytes.padEnd(Math.ceil(bytes.length / 64) * 64 || 64, "0")}`;
};

/** sqrtPriceX96 for a USDC(token0)/c-token(token1) pool quoting `micros` dollars per whole c-token. */
export function sqrtForPrice(micros) {
  // token1 base units per token0 base unit = 10^8 / micros; sqrtPriceX96 = sqrt(that × 2^192).
  const target = (10n ** 8n << 192n) / BigInt(micros);
  let x = 1n << 128n;
  for (let i = 0; i < 200; i += 1) { const next = (x + target / x) >> 1n; if (next === x) break; x = next; }
  return x;
}

/**
 * @param {object} [options]
 * @param {string | (() => string)} [options.blockTime] block timestamp the RPC reports (ISO)
 * @param {Record<string, bigint>} [options.answers] feed answers by symbol (8 decimals)
 * @param {Record<string, string> | string} [options.updatedAt] each feed's updatedAt, or one for all
 * @param {Record<string, bigint>} [options.poolPrices] pool prices by symbol in micros (default: the feed answers)
 * @param {Record<string, { spotTick: number, twapTick: number } | "old">} [options.twap] each pool's spot tick and its average
 *   tick over any window asked of observe(), by symbol; "old" makes observe() revert as a pool whose observations
 *   do not cover the window does. Without it the pools answer no observe() at all.
 * @param {string[]} [options.paused] symbols whose pause flag is set in Coinbase's oracle registry
 * @param {(call) => unknown} [options.rpc] override for one JSON-RPC call; return undefined to fall through
 * @param {(tokens) => tokens} [options.list] edits the token list the API serves
 * @param {(mappings) => mappings} [options.navFeeds] edits the NAV-feed mapping the API serves
 * @param {Response | (() => Response)} [options.api] answers every Coinbase API request instead
 * @param {(url, init) => Response | undefined} [options.other] answers other URLs
 */
export function baseMarket(options = {}) {
  const calls = { rpc: 0, api: 0, other: 0 };
  const blockTime = () => typeof options.blockTime === "function" ? options.blockTime() : options.blockTime ?? new Date().toISOString();
  const answers = { ...ANSWERS, ...(options.answers ?? {}) };
  const updatedAt = (symbol) => typeof options.updatedAt === "string" ? options.updatedAt : options.updatedAt?.[symbol] ?? blockTime();
  const poolPrice = (symbol) => options.poolPrices?.[symbol] ?? answers[symbol] / 100n;
  const answer = (call) => {
    if (options.rpc) { const custom = options.rpc(call); if (custom !== undefined) return custom; }
    if (call.method === "eth_chainId") return "0x2105";
    if (call.method === "eth_blockNumber") return "0x3c5a692";
    if (call.method === "eth_getBlockByNumber") return { number: call.params[0], timestamp: `0x${Math.floor(Date.parse(blockTime()) / 1000).toString(16)}` };
    if (call.method === "eth_getCode") return "0xef";
    if (call.method !== "eth_call") throw new Error(`unexpected ${call.method}`);
    const { to, data } = call.params[0];
    const target = to.toLowerCase();
    const feed = COINBASE_STOCKS.find((stock) => stock.feed === target);
    if (feed) {
      if (data === "0x7284e416") return abiString(feed.description);
      if (data === "0x313ce567") return `0x${word(8)}`;
      if (data === "0xfeaf968c") { const round = (2n << 64n) + 647n; return `0x${word(round)}${word(answers[feed.symbol])}${word(Math.floor(Date.parse(updatedAt(feed.symbol)) / 1000))}${word(Math.floor(Date.parse(updatedAt(feed.symbol)) / 1000))}${word(round)}`; }
    }
    if (target === ORACLE_REGISTRY && data.startsWith(GET_ORACLE_PARAMS)) {
      const stock = COINBASE_STOCKS.find((entry) => data.endsWith(entry.token.slice(2)));
      if (!stock) throw new Error("execution reverted");
      return `0x${word(REGISTRY_MULTIPLIERS[stock.symbol])}${word(options.paused?.includes(stock.symbol) ? 1 : 0)}`;
    }
    const token = COINBASE_STOCKS.find((stock) => stock.token === target);
    if (token) {
      if (data === "0x313ce567") return `0x${word(8)}`;
      if (data === "0x95d89b41") return abiString(token.symbol);
      if (data.startsWith("0x70a08231")) return `0x${word(0)}`;
    }
    if (target === USDC.address && data === "0x313ce567") return `0x${word(6)}`;
    const pool = STOCK_POOLS.find((entry) => entry.pool === target);
    if (pool) {
      if (data === "0x0dfe1681") return `0x${word(USDC.address)}`;
      if (data === "0xd21220a7") return `0x${word(pool.token)}`;
      const twap = options.twap?.[pool.symbol];
      // slot0: sqrtPriceX96, tick, observationIndex, observationCardinality, observationCardinalityNext, unlocked.
      if (data === "0x3850c7bd") return `0x${word(sqrtForPrice(poolPrice(pool.symbol)))}${word(twap && twap !== "old" ? twap.spotTick : 0)}${word(0)}${word(1)}${word(1)}${word(1)}`;
      // observe([window, 0]): two tick cumulatives, window × the average tick apart, and two liquidity cumulatives.
      if (data.startsWith("0x883bdbfd") && twap) {
        if (twap === "old") throw new Error("execution reverted: OLD");
        const window = BigInt(`0x${data.slice(10 + 128, 10 + 192)}`);
        return `0x${word(64)}${word(160)}${word(2)}${word(-777n)}${word(-777n + BigInt(twap.twapTick) * window)}${word(2)}${word(0)}${word(0)}`;
      }
    }
    if (target === POOL_FACTORY && data.startsWith("0x28af8d0b")) {
      const named = STOCK_POOLS.find((entry) => data.includes(entry.token.slice(2)));
      return `0x${word(named ? named.pool : 0)}`;
    }
    throw new Error(`unexpected call to ${to} with ${data}`);
  };
  const fetcher = async (input, init) => {
    const url = String(input);
    if (url === "https://mainnet.base.org") {
      calls.rpc += 1;
      const body = JSON.parse(init.body);
      return Response.json(body.map((call) => ({ jsonrpc: "2.0", id: call.id, result: answer(call) })));
    }
    if (url.startsWith(COINBASE_API_URL)) {
      calls.api += 1;
      if (options.api) return typeof options.api === "function" ? options.api(url) : options.api;
      if (url.startsWith(`${COINBASE_API_URL}/nav-feeds`)) return Response.json({ nav_feeds: (options.navFeeds ?? ((rows) => rows))(structuredClone(NAV_FEEDS.nav_feeds)) });
      return Response.json({ tokens: (options.list ?? ((rows) => rows))(structuredClone(LIST.tokens)) });
    }
    calls.other += 1;
    return options.other?.(url, init) ?? new Response("not found", { status: 404 });
  };
  return { fetcher, calls };
}

/**
 * Quotes for the seven pinned constituents as the NAV-feed reader makes them, for tests that need a
 * document the MAG7 verifier accepts. `price(index)` gives each one's micros.
 */
export function mag7Quotes(time, price = (index) => 231_250_001n + BigInt(index), feedUpdatedAt = time) {
  return new Map(COINBASE_STOCKS.map((stock, index) => [stock.symbol, {
    symbol: stock.symbol, address: stock.token, priceMicros: price(index), time, source: "coinbase-chainlink-nav-feed-base",
    feed: stock.feed, feedUpdatedAt, multiplier: stock.multiplier,
  }]));
}

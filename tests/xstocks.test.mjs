import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { maxQuoteAgeMinutes } from "../lib/xstocks/cycle.ts";
import {
  basketNavMicros, constituentsWithAddresses, equalWeightsBps, evaluateBasket, fixBasket, parseDecimalMicros, XSTOCKS_CONSTITUENTS, XSTOCKS_PRODUCT,
} from "../lib/xstocks/basket.ts";
import { sha256Hex } from "../lib/engine/fixed.ts";
import { decodeLatestNav, XSTOCKS_PRODUCT_KEY } from "../lib/xstocks/onchain.ts";
import { fetchXStockQuotes, PRICE_SOURCE } from "../lib/xstocks/prices.ts";
import { COINBASE_STOCKS } from "../lib/xstocks/constituents.ts";
import { FEED_MAX_AGE_MS } from "../lib/xstocks/chainlink-prices.ts";
import { ANSWERS, baseMarket } from "./fixtures/base-market.mjs";

const NOW = "2026-09-23T09:00:00.000Z";
const FIRST_SIX = { AAPLc: "231.25", MSFTc: "512.4", NVDAc: "187.431234", AMZNc: "228.9", METAc: "742.05", TSLAc: "402.117" };
const PRICES = { ...FIRST_SIX, GOOGLc: "343.52" };
const address = (index) => `0x${String(index + 1).padStart(40, "a")}`;
const ADDRESSES = XSTOCKS_CONSTITUENTS.map((constituent, index) => `${constituent.symbol}=${address(index)}`).join(",");

function quotes(prices = PRICES, time = NOW) {
  return new Map(Object.entries(prices).map(([symbol, price], index) => [symbol, {
    symbol, address: address(index), priceMicros: parseDecimalMicros(price), time, source: "test",
  }]));
}

test("equal weights always sum to 10,000 bps", () => {
  for (const count of [1, 3, 6, 7]) {
    assert.equal(equalWeightsBps(count).reduce((sum, weight) => sum + weight, 0), 10_000);
  }
  assert.deepEqual(equalWeightsBps(6), [1667, 1667, 1667, 1667, 1666, 1666]);
});

test("decimal prices parse to micros without floating point", () => {
  assert.equal(parseDecimalMicros("187.431234"), 187_431_234n);
  assert.equal(parseDecimalMicros("231.25"), 231_250_000n);
  assert.equal(parseDecimalMicros("0.0000019"), 1n);
  assert.throws(() => parseDecimalMicros("1e3"));
  assert.throws(() => parseDecimalMicros("-4"));
});

test("inception fixing prices the basket at US$100 within rounding", () => {
  const constituents = XSTOCKS_CONSTITUENTS.map((constituent, index) => ({ symbol: constituent.symbol, address: address(index) }));
  const prices = new Map(Object.entries(PRICES).map(([symbol, price]) => [symbol, parseDecimalMicros(price)]));
  const basket = fixBasket(constituents, prices, XSTOCKS_PRODUCT.inceptionNavMicros, NOW);
  const nav = basketNavMicros(basket, prices);
  assert.ok(nav <= XSTOCKS_PRODUCT.inceptionNavMicros);
  assert.ok(XSTOCKS_PRODUCT.inceptionNavMicros - nav < 10n, `rounding loss ${XSTOCKS_PRODUCT.inceptionNavMicros - nav} micros`);
});

test("NAV follows prices once units are fixed", () => {
  const constituents = XSTOCKS_CONSTITUENTS.map((constituent, index) => ({ symbol: constituent.symbol, address: address(index) }));
  const prices = new Map(Object.entries(PRICES).map(([symbol, price]) => [symbol, parseDecimalMicros(price)]));
  const basket = fixBasket(constituents, prices, XSTOCKS_PRODUCT.inceptionNavMicros, NOW);
  const doubled = new Map([...prices].map(([symbol, price]) => [symbol, price * 2n]));
  const nav = basketNavMicros(basket, prices);
  // Each holding floors to a micro-dollar independently, so allow one micro per holding.
  const gap = nav * 2n - basketNavMicros(basket, doubled);
  assert.ok(gap >= -9n && gap <= 9n, `doubling prices moved NAV off 2x by ${gap} micros`);
});

test("a missing or stale price blocks publication", async () => {
  const constituents = constituentsWithAddresses(ADDRESSES);
  const missing = quotes();
  missing.delete("TSLAc");
  const blocked = await evaluateBasket({ constituents, quotes: missing, previous: null, now: NOW, maxQuoteAgeMinutes: 60 });
  assert.equal(blocked.publishable, false);
  assert.match(blocked.blockers.join(" "), /TSLAc/);

  const stale = await evaluateBasket({ constituents, quotes: quotes(PRICES, "2026-09-23T06:00:00.000Z"), previous: null, now: NOW, maxQuoteAgeMinutes: 60 });
  assert.equal(stale.publishable, false);
  assert.equal(stale.status, "awaiting_prices");
});

test("under the default policy a NAV is never published from prices more than ten minutes old", async () => {
  const constituents = constituentsWithAddresses(ADDRESSES);
  const policy = maxQuoteAgeMinutes({});
  // Prices stamped 11:00 and a NAV calculated at 16:00: the record would carry 16:00, so it must not publish.
  const hoursOld = await evaluateBasket({ constituents, quotes: quotes(PRICES, "2026-09-25T11:00:00.000Z"), previous: null, now: "2026-09-25T16:00:00.000Z", maxQuoteAgeMinutes: policy });
  assert.equal(hoursOld.publishable, false);
  assert.match(hoursOld.blockers.join(" "), /300 minutes old/);
  const elevenMinutes = await evaluateBasket({ constituents, quotes: quotes(PRICES, "2026-09-25T15:49:00.000Z"), previous: null, now: "2026-09-25T16:00:00.000Z", maxQuoteAgeMinutes: policy });
  assert.equal(elevenMinutes.publishable, false);
  const fresh = await evaluateBasket({ constituents, quotes: quotes(PRICES, "2026-09-25T15:59:30.000Z"), previous: null, now: "2026-09-25T16:00:00.000Z", maxQuoteAgeMinutes: policy });
  assert.equal(fresh.publishable, true);
});

test("a record carries the time of its oldest price, never later than the calculation", async () => {
  const constituents = constituentsWithAddresses(ADDRESSES);
  const now = "2026-09-25T16:00:00.000Z";
  const older = await evaluateBasket({ constituents, quotes: quotes(PRICES, "2026-09-25T15:57:00.000Z"), previous: null, now, maxQuoteAgeMinutes: 10 });
  assert.equal(older.composition.asOf, "2026-09-25T15:57:00.000Z");
  assert.equal(older.basket.fixedAt, "2026-09-25T15:57:00.000Z");
  // A block read a moment after the cycle started keeps the calculation time.
  const fresh = await evaluateBasket({ constituents, quotes: quotes(PRICES, "2026-09-25T16:00:00.900Z"), previous: null, now, maxQuoteAgeMinutes: 10 });
  assert.equal(fresh.composition.asOf, now);
});

test("unconfigured addresses block publication instead of guessing", async () => {
  const unconfigured = constituentsWithAddresses("").map((constituent, index) => index === 0 ? { ...constituent, address: null } : constituent);
  const evaluation = await evaluateBasket({ constituents: unconfigured, quotes: quotes(), previous: null, now: NOW, maxQuoteAgeMinutes: 60 });
  assert.equal(evaluation.status, "awaiting_configuration");
  assert.equal(evaluation.publishable, false);
});

test("the pinned c-token addresses fill any constituent the configuration leaves out", () => {
  const constituents = constituentsWithAddresses(`AAPLc=${address(0)}`);
  assert.equal(constituents.length, 7);
  assert.equal(constituents[0].address, address(0));
  assert.deepEqual(constituents.slice(5).map((constituent) => [constituent.symbol, constituent.address]), [
    ["TSLAc", "0xb2000000000000000000001e800a7f5189430cd0"], ["GOOGLc", "0xb2000000000000000000002d0ba3164cc74f58b7"],
  ]);
  assert.deepEqual(constituentsWithAddresses().map((constituent) => constituent.address), COINBASE_STOCKS.map((stock) => stock.token));
});

test("adding constituents re-fixes at the prevailing NAV, and waits rather than restart at US$100", async () => {
  const constituents = constituentsWithAddresses(ADDRESSES);
  const six = constituents.slice(0, 6);
  const first = await evaluateBasket({ constituents: six, quotes: quotes(FIRST_SIX), previous: null, now: NOW, maxQuoteAgeMinutes: 60 });
  const later = "2026-09-29T09:00:00.000Z";
  const risen = Object.fromEntries(Object.entries(PRICES).map(([symbol, price]) => [symbol, (Number(price) * 1.07).toFixed(4)]));
  const kept = await evaluateBasket({ constituents: six, quotes: quotes(risen, later), previous: first.basket, now: later, maxQuoteAgeMinutes: 60 });
  const seven = await evaluateBasket({ constituents, quotes: quotes(risen, later), previous: first.basket, now: later, maxQuoteAgeMinutes: 60 });
  assert.equal(seven.publishable, true);
  assert.equal(seven.rebalanced, true);
  assert.equal(seven.basket.holdings.length, 7);
  assert.deepEqual(seven.basket.holdings.map((holding) => holding.weightBps), [1429, 1429, 1429, 1429, 1428, 1428, 1428]);
  // Continuity: the seven-stock basket is worth what the six-stock one was at that moment, not US$100.
  const drift = BigInt(seven.composition.navPerShareMicros) - BigInt(kept.composition.navPerShareMicros);
  assert.ok(drift <= 0n && drift > -10n, `NAV jumped by ${drift} micros when constituents were added`);
  // Without a price for a holding being replaced, the record waits.
  const missing = quotes(risen, later);
  missing.delete("AAPLc");
  const waiting = await evaluateBasket({ constituents: constituents.slice(1), quotes: missing, previous: first.basket, now: later, maxQuoteAgeMinutes: 60 });
  assert.equal(waiting.publishable, false);
  assert.match(waiting.blockers.join(" "), /re-fix without a live price for AAPLc/);
});

test("the published holdings hash is sha256 of the canonical composition", async () => {
  const evaluation = await evaluateBasket({ constituents: constituentsWithAddresses(ADDRESSES), quotes: quotes(), previous: null, now: NOW, maxQuoteAgeMinutes: 60 });
  assert.equal(evaluation.publishable, true);
  assert.equal(evaluation.holdingsHash, await sha256Hex(evaluation.canonical));
  assert.match(evaluation.holdingsHash, /^0x[0-9a-f]{64}$/);
  assert.equal(JSON.parse(evaluation.canonical).navPerShareMicros, evaluation.composition.navPerShareMicros);
});

test("the basket is kept within a quarter and re-fixed at the prevailing NAV in the next", async () => {
  const constituents = constituentsWithAddresses(ADDRESSES);
  const first = await evaluateBasket({ constituents, quotes: quotes(), previous: null, now: NOW, maxQuoteAgeMinutes: 60 });
  const later = "2026-09-29T09:00:00.000Z";
  const risen = Object.fromEntries(Object.entries(PRICES).map(([symbol, price]) => [symbol, (Number(price) * 1.1).toFixed(4)]));
  const same = await evaluateBasket({ constituents, quotes: quotes(risen, later), previous: first.basket, now: later, maxQuoteAgeMinutes: 60 });
  assert.equal(same.rebalanced, false);
  assert.equal(same.basket.fixedAt, NOW);

  const nextQuarter = "2026-10-01T00:05:00.000Z";
  const refixed = await evaluateBasket({ constituents, quotes: quotes(risen, nextQuarter), previous: first.basket, now: nextQuarter, maxQuoteAgeMinutes: 60 });
  assert.equal(refixed.rebalanced, true);
  assert.equal(refixed.basket.fixedAt, nextQuarter);
  // Continuity: the re-fixed basket is worth what the old one was at that moment.
  const drift = BigInt(refixed.composition.navPerShareMicros) - BigInt(same.composition.navPerShareMicros);
  assert.ok(drift <= 0n && drift > -10n, `NAV jumped by ${drift} micros across the re-fixing`);
});

test("latestNav decoding matches the registry's struct layout", () => {
  const word = (value) => BigInt(value).toString(16).padStart(64, "0");
  const hash = "ab".repeat(32);
  const raw = `0x${word(101_234_567n)}${word(0n)}${hash}${word(1_790_000_000n)}${word(1_790_000_012n)}`;
  const decoded = decodeLatestNav(raw);
  assert.equal(decoded.navPerShareMicros, "101234567");
  assert.equal(decoded.holdingsHash, `0x${hash}`);
  assert.equal(decoded.effectiveAt, new Date(1_790_000_000_000).toISOString());
  assert.equal(XSTOCKS_PRODUCT.id, "us-tech-x", "XSTOCKS_PRODUCT_KEY is keccak256 of this id; recompute it if the id changes");
  assert.match(XSTOCKS_PRODUCT_KEY, /^0x[0-9a-f]{64}$/);
});

test("a NAV feed silent for longer than its heartbeat blocks the record, and one within it does not", async () => {
  const constituents = constituentsWithAddresses(ADDRESSES);
  const now = "2026-11-30T15:00:00.000Z";
  const withFeed = (feedUpdatedAt) => new Map([...quotes(PRICES, now)].map(([symbol, quote]) => [symbol, { ...quote, feedUpdatedAt, feed: `0x${"f".repeat(40)}`, multiplier: "1" }]));
  const justInside = new Date(Date.parse(now) - FEED_MAX_AGE_MS).toISOString();
  const inside = await evaluateBasket({ constituents, quotes: withFeed(justInside), previous: null, now, maxQuoteAgeMinutes: 10, maxFeedAgeMs: FEED_MAX_AGE_MS });
  assert.equal(inside.publishable, true);
  // The record's time is the read, not the feed's last update, and the update time is in the document.
  assert.equal(inside.composition.asOf, now);
  assert.equal(inside.composition.holdings[0].feedUpdatedAt, justInside);
  assert.equal(inside.composition.holdings[0].multiplier, "1");
  const past = new Date(Date.parse(now) - FEED_MAX_AGE_MS - 60_000).toISOString();
  const stale = await evaluateBasket({ constituents, quotes: withFeed(past), previous: null, now, maxQuoteAgeMinutes: 10, maxFeedAgeMs: FEED_MAX_AGE_MS });
  assert.equal(stale.publishable, false);
  assert.match(stale.blockers.join(" "), /AAPLc NAV feed last updated 24\.3 hours ago, past its heartbeat/);
  const future = await evaluateBasket({ constituents, quotes: withFeed("2026-11-30T16:00:00.000Z"), previous: null, now, maxQuoteAgeMinutes: 10, maxFeedAgeMs: FEED_MAX_AGE_MS });
  assert.match(future.blockers.join(" "), /Invalid NAV feed update time for AAPLc/);
});

test("quotes come from the pinned NAV feeds at the block's time, the answer as is, with the multiplier beside it", async () => {
  const blockTime = "2026-11-30T15:00:02.000Z";
  const { fetcher } = baseMarket({ blockTime, updatedAt: "2026-11-30T14:31:00.000Z" });
  const result = await fetchXStockQuotes(constituentsWithAddresses(), fetcher);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.quotes.size, 7);
  const aapl = result.quotes.get("AAPLc");
  // 358.32871417 with 8 decimals → 358.328714 dollars, truncated; the 1.0005 multiplier is not applied again.
  assert.equal(ANSWERS.AAPLc, 35832871417n);
  assert.equal(aapl.priceMicros, 358_328_714n);
  assert.equal(aapl.multiplier, "1.0005003893019802");
  assert.equal(aapl.time, blockTime);
  assert.equal(aapl.feedUpdatedAt, "2026-11-30T14:31:00.000Z");
  assert.equal(aapl.feed, "0x787f13dea48db0897cbcdd985de77809d837f988");
  assert.equal(aapl.address, "0xb200000000000000000000c2e324d24d7eecd1fb");
  assert.equal(aapl.source, PRICE_SOURCE);
});

test("an unreadable feed RPC leaves no quotes and says why; the API gate is reported separately", async () => {
  const { fetcher } = baseMarket({ rpc: (call) => call.method === "eth_chainId" ? "0x1" : undefined, api: () => new Response("down", { status: 503 }) });
  const result = await fetchXStockQuotes(constituentsWithAddresses(), fetcher);
  assert.equal(result.quotes.size, 0);
  assert.match(result.warnings.join(" "), /NAV feeds on Base unreadable: The RPC is not Base mainnet \(8453\)/);
  assert.match(result.blockers.join(" "), /Coinbase Tokenized Stocks API unavailable \(HTTP 503\); nothing is recorded/);
});

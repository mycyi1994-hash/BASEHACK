import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { env } from "cloudflare:workers";
import {
  INDICATIVE, INDICATIVE_STATUS_SELECTOR, averageTick, decodeIndicativeStatus, indicativeReason, indicativeValue, readIndicativeContract, readPoolTwaps, sqrtPriceAtTick, tickPrice8,
} from "../lib/stocks/indicative.ts";
import { dexNavGauge, gaugeUnitsOf, readDexNavGauge, wantsIndicative } from "../lib/stocks/dex-nav-gauge.ts";
import { fixBasket, serializeBasket, WAD } from "../lib/stocks/basket.ts";
import { STATE_BASKET } from "../lib/stocks/cycle.ts";
import { COINBASE_STOCKS } from "../lib/stocks/constituents.ts";
import { STOCK_POOLS } from "../lib/stocks/pool-prices.ts";
import { BASE_MAINNET_DEPLOYMENT, UNDEPLOYED_MAINNET, setTestMainnetDeployment } from "../lib/deployment.ts";
import { GENERATED_BASE_MAINNET } from "../lib/deployment-generated.ts";
import { clearReadCache } from "../lib/read-cache.ts";
import { GET } from "../app/api/v1/mag7/dex-gauge/route.ts";
import { OPENAPI } from "../app/api/v1/openapi.json/route.ts";
import { schemaErrors } from "./openapi-check.mjs";
import { ANSWERS, baseMarket, word } from "./fixtures/base-market.mjs";

// The weekend indicative value: MAG7's units at the Aerodrome pools' 30-minute average price while
// the US market is closed. Indicative, never a NAV. The arithmetic is checked against what the
// contract returned on a Base mainnet fork (fixtures/base-tokenized-stocks/indicative-fork-run.json,
// `npm run fork:indicative`), and the reader, the gauge and the public API against a mocked Base.

const FORK = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/indicative-fork-run.json", import.meta.url), "utf8"));
const WEEKEND = FORK.runs.find((run) => run.forkBlock === 63438124);
const IN_SESSION = FORK.runs.find((run) => run.forkBlock === 63015124);
// Saturday 28 Nov 2026 10:00 New York, Monday 30 Nov 10:00 (open) and Monday 21:00 (closed, not a weekend).
const SATURDAY = "2026-11-28T15:00:00.000Z";
const MONDAY = "2026-11-30T15:00:00.000Z";
const MONDAY_NIGHT = "2026-12-01T02:00:00.000Z";
const INDICATIVE_NAV = "0x" + "7".repeat(40);

/** The pools' ticks as the fork run read them on the Saturday, by symbol. */
const SATURDAY_TICKS = Object.fromEntries(WEEKEND.contract.pools.map((row) => [row.symbol, { spotTick: row.spotTick, twapTick: row.twapTick }]));
const market = (twap = SATURDAY_TICKS, extra = {}) => baseMarket({ blockTime: SATURDAY, updatedAt: "2026-11-27T18:35:16.000Z", twap, ...extra });
/** A basket fixed at $100 from the recorded feed answers, as the publisher fixes it. */
const fixing = () => {
  const basket = fixBasket(COINBASE_STOCKS.map((stock) => ({ symbol: stock.symbol, address: stock.token })), new Map(Object.entries(ANSWERS).map(([symbol, answer]) => [symbol, answer / 100n])), 100_000_000n, "2026-10-01T13:30:00.000Z");
  return { basket, units: gaugeUnitsOf(basket) };
};

test("the tick arithmetic reproduces what GrabitIndicativeNav returned on the Base mainnet fork", () => {
  for (const run of FORK.runs) {
    assert.equal(run.identical, true);
    let value = 0n;
    for (const row of run.contract.pools) {
      // USDC is token0 in every pinned pool; the contract's price at the average tick is the app's.
      assert.equal(row.stableIsToken0, true);
      assert.equal(tickPrice8(row.twapTick, row.stableIsToken0).toString(), row.twapPrice8, `${row.symbol} at block ${run.forkBlock}`);
      value += (BigInt(row.unitsWad) * BigInt(row.twapPrice8)) / WAD;
    }
    assert.equal(value.toString(), run.contract.indicativeStatus.value);
    const mirror = indicativeValue(run.contract.pools.map((row) => ({ unitsWad: BigInt(row.unitsWad), twapTick: row.twapTick, spotTick: row.spotTick, stableIsToken0: row.stableIsToken0, answer: BigInt(row.feedAnswer8) })));
    assert.deepEqual([mirror.status, mirror.value8.toString(), mirror.frozenNav8.toString(), Number(mirror.deviationBps)], ["ok", run.contract.indicativeStatus.value, run.contract.indicativeStatus.frozenNav, run.contract.indicativeStatus.deviationBps]);
  }
  // The weekend block: the pools had drifted 0.40% below Friday's NAV; in session the contract answers the official NAV.
  assert.equal(WEEKEND.contract.indicativeStatus.value, "9959826560");
  assert.equal(WEEKEND.contract.indicativeStatus.frozenNav, "10000000005");
  assert.equal(WEEKEND.contract.indicativeStatus.deviationBps, -40);
  assert.deepEqual(WEEKEND.contract.sessionAwareValue, { value: "9959826560", source: "IndicativeTwap", updatedAt: WEEKEND.readAtTime });
  assert.equal(IN_SESSION.contract.sessionAwareValue.source, "OfficialNav");
  assert.equal(IN_SESSION.contract.sessionAwareValue.value, IN_SESSION.contract.officialNav.nav);
  assert.equal(IN_SESSION.app.shownByTheGaugeAtThisTime, false);
  assert.equal(WEEKEND.app.shownByTheGaugeAtThisTime, true);
  for (const check of WEEKEND.preflight) assert.deepEqual([check.observationCardinality, check.coversWindow], [5401, true], check.symbol);
  assert.equal(WEEKEND.contract.description, "Grabit MAG7 / USD indicative (DEX TWAP)");
});

test("sqrtPriceAtTick is Uniswap's TickMath, and the average tick rounds toward negative infinity", () => {
  assert.equal(sqrtPriceAtTick(0), 1n << 96n);
  assert.equal(sqrtPriceAtTick(-887_272), 4_295_128_739n);
  assert.equal(sqrtPriceAtTick(887_272), 1_461_446_703_485_210_103_287_273_052_203_988_822_378_723_970_342n);
  assert.throws(() => sqrtPriceAtTick(887_273), /out of range/);
  assert.throws(() => sqrtPriceAtTick(1.5), /out of range/);
  assert.equal(averageTick(0n, -3_909n * 1_800n, 1_800), -3_909);
  assert.equal(averageTick(0n, -3_909n * 1_800n - 1n, 1_800), -3_910);
  assert.equal(averageTick(0n, 3_909n * 1_800n + 1_799n, 1_800), 3_909);
  assert.equal(averageTick(-5n, -5n, 1_800), 0);
  // NVDAc/USDC on Sat 28 Nov 2026: tick −3909 is $147.82817835; a tick is 0.01%.
  assert.equal(tickPrice8(-3_909, true), 14_782_817_835n);
  assert.ok(Math.abs(Number(tickPrice8(-3_910, true)) / Number(tickPrice8(-3_909, true)) - 1.0001) < 1e-9);
  // 18-decimal dollars: the same price, scaled down from 18 to 8 decimals.
  assert.ok(Math.abs(Number(tickPrice8(-3_909 - 276_324, true, 8, 18)) / 14_782_817_835 - 1) < 2e-4);
});

test("the pools' TWAPs are read at one block: slot0 and observe([1800, 0]) for each pinned pool", async () => {
  const { fetcher, calls } = market();
  const read = await readPoolTwaps(fetcher);
  assert.equal(read.windowSeconds, 1_800);
  assert.equal(read.blockTime, SATURDAY);
  assert.deepEqual(read.twaps.map((twap) => twap.symbol), COINBASE_STOCKS.map((stock) => stock.symbol));
  for (const twap of read.twaps) {
    const row = WEEKEND.contract.pools.find((entry) => entry.symbol === twap.symbol);
    assert.deepEqual([twap.twapTick, twap.spotTick, twap.price8, twap.stableIsToken0, twap.pool], [row.twapTick, row.spotTick, row.twapPrice8, true, row.pool.toLowerCase()], twap.symbol);
  }
  // Head (chain id and block number), then the block and 14 calls, ten to a request.
  assert.equal(calls.rpc, 3);
  // A pool whose observations do not reach back over the window answers nothing: the read fails, no number is made up.
  await assert.rejects(readPoolTwaps(market({ ...SATURDAY_TICKS, NVDAc: "old" }).fetcher), /OLD|did not answer|reverted/);
});

test("while the session is closed the gauge adds the indicative value, labelled, beside the frozen NAV", async () => {
  const { basket, units } = fixing();
  const gauge = await readDexNavGauge(units, { fetcher: market().fetcher, now: () => Date.parse(SATURDAY) });
  assert.equal(gauge.state, "frozen");
  const indicative = gauge.indicative;
  assert.equal(indicative.state, "indicative");
  assert.equal(indicative.label, "Weekend indicative value");
  // Σ floor(units × TWAP price / 1e18) and Σ floor(units × feed answer / 1e18), computed here on their own.
  const prices = Object.fromEntries(WEEKEND.contract.pools.map((row) => [row.symbol, BigInt(row.twapPrice8)]));
  const value = basket.holdings.reduce((sum, holding) => sum + (holding.unitsWad * prices[holding.symbol]) / WAD, 0n);
  const frozen = basket.holdings.reduce((sum, holding) => sum + (holding.unitsWad * ANSWERS[holding.symbol]) / WAD, 0n);
  assert.equal(indicative.value8, value.toString());
  assert.equal(indicative.frozenNav8, frozen.toString());
  assert.equal(indicative.valueMicros, (value / 100n).toString());
  assert.equal(indicative.frozenNavMicros, (frozen / 100n).toString());
  assert.equal(indicative.gapBps, Number(((value - frozen) * 1_000_000n) / frozen) / 100);
  assert.ok(indicative.gapBps < -30 && indicative.gapBps > -50, "the Saturday pools sat about 0.4% below Friday's feeds");
  assert.deepEqual([indicative.windowSeconds, indicative.maxTickDeviation, indicative.maxNavDeviationBps], [INDICATIVE.windowSeconds, INDICATIVE.maxTickDeviation, INDICATIVE.maxNavDeviationBps]);
  assert.equal(indicative.rows.length, 7);
  assert.equal(indicative.contract, null, "no contract is pinned");
  assert.equal(indicative.blockTime, SATURDAY);
  // The spot comparison beside it is untouched.
  assert.equal(gauge.basket.state, "frozen");
  // Closed on a weekday night: the same value under the other label.
  const night = await readDexNavGauge(units, { fetcher: market().fetcher, now: () => Date.parse(MONDAY_NIGHT) });
  assert.equal(night.indicative.label, "Closed-market indicative value");
  // A weeknight: the US session is closed and the feeds' own hours are open; on the Saturday they are not.
  assert.deepEqual([night.state, night.feedsLive, gauge.state, gauge.feedsLive], ["frozen", true, "frozen", false]);
  assert.equal(night.indicative.value8, value.toString());
});

test("in session there is no indicative value; closed without a basket it is unavailable with the reason; the pools' history is not read for either", async () => {
  const { units } = fixing();
  const observed = [];
  const spy = (extra) => market(SATURDAY_TICKS, { rpc: (call) => { if (call.method === "eth_call" && call.params[0].data.startsWith("0x883bdbfd")) observed.push(call.params[0].to); return undefined; }, ...extra });
  const open = await readDexNavGauge(units, { fetcher: spy().fetcher, now: () => Date.parse(MONDAY) });
  assert.equal(open.state, "live");
  assert.equal(open.indicative, null);
  const noUnits = await readDexNavGauge(null, { fetcher: spy().fetcher, now: () => Date.parse(SATURDAY) });
  assert.equal(noUnits.state, "frozen");
  // Closed and with no basket fixing: an explicit answer with its reason, never null and never a number.
  assert.deepEqual(noUnits.indicative, { state: "unavailable", reason: "No MAG7 basket has been fixed yet, so there are no units per share to value." });
  assert.deepEqual(observed, [], "observe() was never called");
  assert.equal(wantsIndicative(MONDAY, units), false);
  assert.equal(wantsIndicative(SATURDAY, units), true);
  assert.equal(wantsIndicative(SATURDAY, null), false);
  // Early close: Friday 27 Nov 2026 from 17:00 New York (22:00Z) the session is closed and the value is wanted.
  assert.equal(wantsIndicative("2026-11-27T21:59:00.000Z", units), false);
  assert.equal(wantsIndicative("2026-11-27T22:00:00.000Z", units), true);
  // The pure function shows nothing it was not given: the same reads without the TWAPs carry no figure, and say why.
  const feeds = { blockNumber: 1, blockTime: SATURDAY, prices: COINBASE_STOCKS.map((stock) => ({ symbol: stock.symbol, token: stock.token, feed: stock.feed, description: stock.description, roundId: "1", answer: ANSWERS[stock.symbol].toString(), priceMicros: (ANSWERS[stock.symbol] / 100n).toString(), updatedAt: SATURDAY })) };
  const pools = { blockNumber: 1, blockTime: SATURDAY, prices: STOCK_POOLS.map((pool) => ({ symbol: pool.symbol, token: pool.token, pool: pool.pool, stable: "USDC", priceMicros: (ANSWERS[pool.symbol] / 100n).toString() })) };
  assert.deepEqual(dexNavGauge(feeds, pools, units, SATURDAY).indicative, { state: "unavailable", reason: "The pools’ average prices were not read for this answer." });
  assert.deepEqual(dexNavGauge(feeds, pools, units, SATURDAY, { error: "The pools could not be read." }).indicative, { state: "unavailable", reason: "The pools could not be read." });
  assert.equal(dexNavGauge(feeds, pools, units, MONDAY, { error: "ignored in session" }).indicative, null);
});

test("a value that cannot be trusted is unavailable with the reason, never a number", async () => {
  const { units } = fixing();
  const at = { now: () => Date.parse(SATURDAY) };
  // A pool whose observations do not cover the window.
  const short = await readDexNavGauge(units, { fetcher: market({ ...SATURDAY_TICKS, TSLAc: "old" }).fetcher, ...at });
  assert.equal(short.state, "frozen", "the spot gauge is still shown");
  assert.equal(short.indicative.state, "unavailable");
  assert.match(short.indicative.reason, /price history on Base could not be read.*does not reach back 30 minutes/);
  assert.equal("value8" in short.indicative, false);
  // A pool whose 30-minute average is more than 100 ticks (1%) from its last trade.
  const jumped = await readDexNavGauge(units, { fetcher: market({ ...SATURDAY_TICKS, METAc: { spotTick: SATURDAY_TICKS.METAc.twapTick + 101, twapTick: SATURDAY_TICKS.METAc.twapTick } }).fetcher, ...at });
  assert.deepEqual(jumped.indicative, { state: "unavailable", reason: "The METAc pool’s 30-minute average is more than 1% from its last trade, so no average is shown." });
  const atBound = await readDexNavGauge(units, { fetcher: market({ ...SATURDAY_TICKS, METAc: { spotTick: SATURDAY_TICKS.METAc.twapTick + 100, twapTick: SATURDAY_TICKS.METAc.twapTick } }).fetcher, ...at });
  assert.equal(atBound.indicative.state, "indicative");
  // Every pool 16% above the feeds: outside the 15% band.
  const far = Object.fromEntries(Object.entries(SATURDAY_TICKS).map(([symbol, ticks]) => [symbol, { spotTick: ticks.twapTick - 1_500, twapTick: ticks.twapTick - 1_500 }]));
  const outside = await readDexNavGauge(units, { fetcher: market(far).fetcher, ...at });
  assert.deepEqual(outside.indicative, { state: "unavailable", reason: "The pools’ value is more than 15% from the last NAV, so it is not shown." });
  assert.equal(indicativeReason("window_not_covered", "NVDAc"), "The NVDAc pool’s price history on Base does not reach back 30 minutes.");
  assert.equal(indicativeReason("ok", null), "");
  // The mirror's own status codes, as the contract orders its checks.
  const leg = { unitsWad: WAD, twapTick: -3_909, spotTick: -3_909, stableIsToken0: true, answer: 14_961_143_864n };
  assert.equal(indicativeValue([leg]).status, "ok");
  assert.deepEqual([indicativeValue([leg, { ...leg, spotTick: -4_010 }]).status, indicativeValue([leg, { ...leg, spotTick: -4_010 }]).index], ["twap_spot_deviation", 1]);
  assert.equal(indicativeValue([{ ...leg, answer: 0n }]).status, "non_positive_answer");
  assert.equal(indicativeValue([{ ...leg, twapTick: 887_272, spotTick: 887_272 }]).status, "pool_call_failed");
  assert.equal(indicativeValue([{ ...leg, answer: 20_000_000_000n }]).status, "outside_nav_band");
  assert.equal(indicativeValue([{ ...leg, answer: 20_000_000_000n }], { maxTickDeviation: 100, maxNavDeviationBps: 3_000 }).status, "ok");
});

test("GrabitIndicativeNav is not pinned; once it is, its answer at the same block is read beside the app's", async () => {
  // Pinned only from the generated deployment record (null until `npm run deploy:mainnet-readonly -- --with-indicative`).
  assert.equal(BASE_MAINNET_DEPLOYMENT.indicativeNav, GENERATED_BASE_MAINNET?.indicativeNav ?? null);
  assert.equal(UNDEPLOYED_MAINNET.indicativeNav, null);
  setTestMainnetDeployment(UNDEPLOYED_MAINNET);
  try { assert.equal(await readIndicativeContract(() => { throw new Error("no request may be sent"); }), null); } finally { setTestMainnetDeployment(null); }

  const { units } = fixing();
  const plain = await readDexNavGauge(units, { fetcher: market().fetcher, now: () => Date.parse(SATURDAY) });
  const value8 = plain.indicative.value8;
  // word() reads a string as hex, so the decimal strings go in as integers.
  const answer = (value, status = 0) => `0x${word(BigInt(value))}${word(BigInt(plain.indicative.frozenNav8))}${word(-40n)}${word(status)}${word(0)}`;
  const withContract = (result) => {
    const asked = [];
    const { fetcher } = market(SATURDAY_TICKS, { rpc: (call) => {
      if (call.method !== "eth_call" || call.params[0].to !== INDICATIVE_NAV) return undefined;
      asked.push(call.params);
      assert.equal(call.params[0].data, INDICATIVE_STATUS_SELECTOR);
      if (result instanceof Error) throw result;
      return result;
    } });
    return { fetcher, asked };
  };
  try {
    setTestMainnetDeployment({ indicativeNav: INDICATIVE_NAV });
    const same = withContract(answer(value8));
    const matches = await readDexNavGauge(units, { fetcher: same.fetcher, now: () => Date.parse(SATURDAY) });
    assert.deepEqual(matches.indicative.contract, { state: "matches", address: INDICATIVE_NAV, value8, status: "ok" });
    // Read at the block the pools' TWAPs were read at, so the two numbers are comparable.
    assert.equal(same.asked[0][1], `0x${matches.indicative.blockNumber.toString(16)}`);
    const differs = await readDexNavGauge(units, { fetcher: withContract(answer(BigInt(value8) + 1n)).fetcher, now: () => Date.parse(SATURDAY) });
    assert.deepEqual(differs.indicative.contract, { state: "differs", address: INDICATIVE_NAV, value8: (BigInt(value8) + 1n).toString(), status: "ok" });
    assert.equal(differs.indicative.value8, value8, "the app's own figure is unchanged");
    const refused = await readDexNavGauge(units, { fetcher: withContract(answer(0n, 3)).fetcher, now: () => Date.parse(SATURDAY) });
    assert.deepEqual(refused.indicative.contract, { state: "differs", address: INDICATIVE_NAV, value8: "0", status: "twap_spot_deviation" });
    const broken = await readDexNavGauge(units, { fetcher: withContract("0x").fetcher, now: () => Date.parse(SATURDAY) });
    assert.deepEqual(broken.indicative.contract, { state: "unreadable", address: INDICATIVE_NAV, reason: "The indicative contract on Base could not be read: The indicative contract returned an unexpected answer." });
    assert.equal(broken.indicative.state, "indicative");
  } finally { setTestMainnetDeployment(null); }
  assert.deepEqual(decodeIndicativeStatus(answer(123n, 6)), { status: "outside_nav_band", index: 0, value8: "123", frozenNav8: plain.indicative.frozenNav8, deviationBps: -40 });
  assert.throws(() => decodeIndicativeStatus(answer(1n, 7)), /unknown status/);
});

const schema = readFileSync(new URL("../drizzle/0000_giant_speedball.sql", import.meta.url), "utf8");
function database(basket) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(schema);
  if (basket) sql.prepare("INSERT INTO engine_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)").run(STATE_BASKET, serializeBasket(basket));
  return { prepare(query) {
    if (!/^\s*SELECT/i.test(query)) throw Error("Unexpected write on a read-only request");
    const prepared = sql.prepare(query);
    let args = [];
    return { bind(...values) { args = values; return this; }, async first() { return prepared.get(...args) ?? null; }, async all() { return { results: prepared.all(...args) }; }, async run() { throw Error("write"); } };
  } };
}

test("GET /api/v1/mag7/dex-gauge carries the indicative value while closed, marked not a NAV, and null in session", async (t) => {
  const { basket } = fixing();
  env.DB = database(basket);
  const responseSchema = OPENAPI.paths["/api/v1/mag7/dex-gauge"].get.responses[200].content["application/json"].schema;
  t.mock.method(globalThis, "fetch", market().fetcher);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(SATURDAY) });
  clearReadCache();
  const closed = await (await GET()).json();
  assert.deepEqual(schemaErrors(closed, responseSchema), []);
  assert.equal(closed.state, "frozen");
  assert.equal(closed.indicative.state, "indicative");
  assert.equal(closed.indicative.label, "Weekend indicative value");
  assert.equal(closed.indicative.notANav, true);
  assert.match(closed.indicative.valueUsd, /^\d+\.\d{6}$/);
  assert.equal(closed.indicative.valueUsd, `${closed.indicative.valueMicros.slice(0, -6)}.${closed.indicative.valueMicros.slice(-6)}`);
  assert.equal(closed.indicative.contract, null);
  assert.match(closed.indicativeRule, /^Indicative only, not a NAV: nothing settles on it\./);
  assert.match(responseSchema.properties.indicative.description, /^Indicative only, not a NAV/);
  // A pool without enough history: the field says why and carries no number.
  t.mock.method(globalThis, "fetch", market({ ...SATURDAY_TICKS, AAPLc: "old" }).fetcher);
  clearReadCache();
  const short = await (await GET()).json();
  assert.deepEqual(schemaErrors(short, responseSchema), []);
  assert.deepEqual(Object.keys(short.indicative), ["state", "reason"]);
  assert.equal(short.indicative.state, "unavailable");
  // In session the field is null.
  t.mock.timers.setTime(Date.parse(MONDAY));
  t.mock.method(globalThis, "fetch", baseMarket({ blockTime: MONDAY, updatedAt: MONDAY, twap: SATURDAY_TICKS }).fetcher);
  clearReadCache();
  const open = await (await GET()).json();
  assert.deepEqual(schemaErrors(open, responseSchema), []);
  assert.equal(open.state, "live");
  assert.equal(open.indicative, null);
});

test("llms.txt and the pools' pins the indicative value reads are the ones the gauge reads", () => {
  const llms = readFileSync(new URL("../public/llms.txt", import.meta.url), "utf8");
  assert.match(llms, /weekend indicative value/);
  assert.match(llms, /labelled indicative, not a NAV/);
  assert.deepEqual(WEEKEND.contract.pools.map((row) => row.pool.toLowerCase()), STOCK_POOLS.map((pool) => pool.pool));
});

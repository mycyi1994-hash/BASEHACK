// The story page (/weekend) shows one recorded weekend. Every figure it shows comes from
// lib/story/weekend-record.ts, and every figure there must be the one in its fixture file: these tests
// read the files and compare, so the page cannot carry a number nobody read from Base.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { COINBASE_STOCKS } from "../lib/stocks/constituents.ts";
import { FEED_MAX_AGE_MS } from "../lib/stocks/chainlink-prices.ts";
import { closedMarketFeePips } from "../lib/stocks/closed-market.ts";
import { marketSession } from "../lib/stocks/market-session.ts";
import { differenceBps, poolPriceMicros, STOCK_POOLS } from "../lib/stocks/pool-prices.ts";
import {
  ALL_FEEDS_STALE_AT, FEEDS_FIRST_UPDATE, FEEDS_LAST_UPDATE, FORK_STALE_CHECK, FRIDAY_ADAPTER_REVERT, FRIDAY_CLOSE, FRIDAY_ROUNDS, MONDAY_BASKET, MONDAY_BLOCKS, MONDAY_FEEDS_NEWEST_UPDATE, MONDAY_FEEDS_OLDEST_UPDATE,
  MONDAY_FIRST_RECORD, MONDAY_OPEN, MONDAY_READ_AT, MONDAY_REGISTRY, MONDAY_SEED_RECORD, SATURDAY_FEEDS_READ_AT, SATURDAY_INDICATIVE, SATURDAY_POOLS_READ_AT,
  SUNDAY_BLOCKS, SUNDAY_READ_AT, SUNDAY_RULE, WEEKEND_FIXTURES, WEEKEND_ROWS, span, widest,
} from "../lib/story/weekend-record.ts";
import { POOL_TOLERANCE } from "../lib/stocks/pool-prices.ts";
import { BASE_SEPOLIA_DEPLOYMENT } from "../lib/deployment.ts";
import { newYorkStamp, utcClock, utcStamp } from "../lib/story/time.ts";

const fixture = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const FEEDS = fixture(WEEKEND_FIXTURES.feeds);
const POOLS = fixture(WEEKEND_FIXTURES.pools);
const FORK = fixture(WEEKEND_FIXTURES.forkRun);
const SUNDAY = fixture(WEEKEND_FIXTURES.sunday);
const HOLIDAYS = fixture(WEEKEND_FIXTURES.holidays);
const MONDAY = fixture(WEEKEND_FIXTURES.monday);
const RECORDS = fixture(WEEKEND_FIXTURES.records);

test("the story's rows are the seven constituents, in the basket's order", () => {
  assert.deepEqual(WEEKEND_ROWS.map(row => row.symbol), COINBASE_STOCKS.map(stock => stock.symbol));
  for (const path of Object.values(WEEKEND_FIXTURES)) assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), path);
});

test("Friday: each feed's answer and last update are the ones read on Saturday, and the fork run read the same", () => {
  assert.equal(FEEDS.readAt, SATURDAY_FEEDS_READ_AT);
  for (const row of WEEKEND_ROWS) {
    const read = FEEDS.feeds.find(feed => feed.symbol === row.symbol);
    assert.ok(read, row.symbol);
    assert.equal(read.updatedAt, row.feedUpdatedAt, `${row.symbol} updatedAt`);
    // The fixture keeps the 8-decimal answer as a number; the story keeps micros, cut as the app cuts them.
    assert.equal((BigInt(Math.round(read.answer * 1e8)) / 100n).toString(), row.navMicros, `${row.symbol} answer`);
    const fork = FORK.feeds.find(feed => feed.symbol === row.symbol);
    assert.equal(fork.priceMicros, row.navMicros, `${row.symbol} in the fork run`);
    assert.equal(fork.updatedAt, row.feedUpdatedAt);
    // Every one of those updates was on Friday 27 November 2026, New York time, and before the read.
    assert.match(newYorkStamp(row.feedUpdatedAt), /^Fri 27 Nov, \d\d:\d\d New York$/);
  }
  assert.equal(utcClock(FEEDS_FIRST_UPDATE), "15:17 UTC");
  assert.equal(utcClock(FEEDS_LAST_UPDATE), "19:27 UTC");
  assert.equal(newYorkStamp(FEEDS_LAST_UPDATE), "Fri 27 Nov, 14:27 New York");
  // NYSE's own calendar has the early close the page mentions.
  assert.match(JSON.stringify(HOLIDAYS.footnotes), /close early at 1:00 p\.m\.[^"]*Friday, November 27, 2026/);
});

test("Saturday: each pool's price is computed from its recorded slot0, and the gap from that price and the feed", () => {
  assert.equal(POOLS.readAt, SATURDAY_POOLS_READ_AT);
  for (const row of WEEKEND_ROWS) {
    const read = POOLS.pools.find(pool => pool.symbol === row.symbol);
    assert.equal(read.pool.toLowerCase(), STOCK_POOLS.find(pool => pool.symbol === row.symbol).pool, `${row.symbol} is the pinned pool`);
    const micros = poolPriceMicros(BigInt(`0x${read.slot0.slice(2, 66)}`), true);
    assert.equal(row.saturday.poolMicros, micros.toString(), `${row.symbol} pool price`);
    assert.equal(row.saturday.gapBps, differenceBps(micros, BigInt(row.navMicros)), `${row.symbol} gap`);
  }
  const worst = widest(WEEKEND_ROWS.map(row => ({ symbol: row.symbol, gapBps: row.saturday.gapBps })));
  assert.deepEqual(worst, { symbol: "NVDAc", gapBps: -89.58 });
  assert.equal(WEEKEND_ROWS.filter(row => row.saturday.gapBps < 0).length, 6);
});

test("Saturday: the fork run's stale check is the one recorded, one second past the oldest feed's limit", () => {
  assert.equal(FORK.forkBlock, FORK_STALE_CHECK.forkBlock);
  assert.equal(FORK.staleCheck.at, FORK_STALE_CHECK.at);
  assert.equal(FORK.staleCheck.status, FORK_STALE_CHECK.status);
  assert.equal(FORK.staleCheck.symbol, FORK_STALE_CHECK.symbol);
  assert.equal(FORK.staleCheck.latestRoundDataReverted, true);
  assert.equal(Date.parse(FORK_STALE_CHECK.at), Date.parse(FEEDS_FIRST_UPDATE) + FEED_MAX_AGE_MS + 1000);
  assert.equal(FORK.contract.maxFeedAgeSeconds * 1000, FEED_MAX_AGE_MS);
});

test("Sunday: the feeds had not moved since Friday, and each pool's price and gap are the ones the API served", () => {
  const served = SUNDAY.response;
  assert.equal(served.readAt, SUNDAY_READ_AT);
  assert.equal(served.state, "frozen");
  assert.equal(served.stale, false);
  assert.deepEqual({ feeds: served.feeds.blockNumber, pools: served.pools.blockNumber }, SUNDAY_BLOCKS);
  assert.equal(served.frozenSince, FEEDS_LAST_UPDATE);
  for (const row of WEEKEND_ROWS) {
    const read = served.constituents.find(entry => entry.symbol === row.symbol);
    assert.equal(read.navMicros, row.navMicros, `${row.symbol}: the same answer as on Saturday`);
    assert.equal(read.feedUpdatedAt, row.feedUpdatedAt, `${row.symbol}: the same update time as on Saturday`);
    assert.equal(read.poolMicros, row.sunday.poolMicros);
    assert.equal(read.gapBps, row.sunday.gapBps);
    assert.equal(differenceBps(BigInt(read.poolMicros), BigInt(read.navMicros)), row.sunday.gapBps, `${row.symbol}: the gap follows from the two prices`);
    assert.equal(row.poolMoveBps, differenceBps(BigInt(row.sunday.poolMicros), BigInt(row.saturday.poolMicros)));
  }
  const worst = widest(WEEKEND_ROWS.map(row => ({ symbol: row.symbol, gapBps: row.sunday.gapBps })));
  assert.deepEqual(worst, { symbol: "NVDAc", gapBps: 130.37 });
  assert.equal(WEEKEND_ROWS.filter(row => row.sunday.gapBps > 0).length, 7);
  assert.equal(WEEKEND_ROWS.find(row => row.symbol === "NVDAc").poolMoveBps, 221.95);
  assert.equal(span(FEEDS_LAST_UPDATE, SUNDAY_READ_AT), "45 h 13 min");
});

test("the times around the recordings come from the calendar and the feed limit, not from a typed date", () => {
  // By the app's calendar the session was open on Friday and closed at each recording.
  assert.equal(marketSession("2026-11-27T15:00:00.000Z").open, true);
  assert.equal(marketSession(Date.parse(FRIDAY_CLOSE) - 1000).open, true);
  assert.equal(marketSession(FRIDAY_CLOSE).open, false);
  for (const at of [SATURDAY_FEEDS_READ_AT, SATURDAY_POOLS_READ_AT, FORK_STALE_CHECK.at, SUNDAY_READ_AT]) assert.equal(marketSession(at).reason, "weekend", at);
  assert.equal(MONDAY_OPEN, marketSession(SUNDAY_READ_AT).nextOpenAt);
  assert.equal(SUNDAY.response.session.nextOpenAt, MONDAY_OPEN, "the API said the same next open");
  assert.equal(marketSession(MONDAY_OPEN).open, true);
  assert.equal(utcStamp(MONDAY_OPEN), "Mon 30 Nov, 09:00 UTC");
  assert.equal(newYorkStamp(MONDAY_OPEN), "Mon 30 Nov, 04:00 New York");
  assert.equal(Date.parse(ALL_FEEDS_STALE_AT), Date.parse(FEEDS_LAST_UPDATE) + FEED_MAX_AGE_MS);
  assert.ok(Date.parse(ALL_FEEDS_STALE_AT) < Date.parse(SUNDAY_READ_AT), "by Sunday's reading every feed was past its limit");
});

test("the fee the story quotes for Sunday is the hooks' closed-market rule at the recorded times", () => {
  const age = Math.floor((Date.parse(SUNDAY_READ_AT) - Date.parse(FRIDAY_CLOSE)) / 1000);
  assert.equal(SUNDAY_RULE.recordAgeSeconds, age);
  assert.equal(SUNDAY_RULE.awayFeePips, closedMarketFeePips(age));
  assert.equal(SUNDAY_RULE.awayFeePips, 50_000, "past 24 hours the fee away from the NAV is 5%");
  assert.equal(SUNDAY_RULE.towardFeePips, 3_000);
  // The page says the fee is more than the widest gap only because it is.
  assert.ok(SUNDAY_RULE.awayFeePips / 100 > Math.max(...WEEKEND_ROWS.map(row => Math.abs(row.sunday.gapBps))));
});

test("Friday's early close: the session ends at 17:00 New York, and the feeds' own rounds and the adapter's fork run say the same", () => {
  assert.equal(FRIDAY_CLOSE, "2026-11-27T22:00:00.000Z");
  assert.equal(newYorkStamp(FRIDAY_CLOSE), "Fri 27 Nov, 17:00 New York");
  assert.equal(utcStamp(FRIDAY_CLOSE), "Fri 27 Nov, 22:00 UTC");
  assert.match(Object.values(HOLIDAYS.footnotes).join(" "), /close early at 1:00 p\.m\..*Friday, November 27, 2026.*late trading sessions will close at 5:00 p\.m\./);
  // Every feed's last update of the day was before the early close.
  for (const row of WEEKEND_ROWS) assert.ok(Date.parse(row.feedUpdatedAt) < Date.parse(FRIDAY_CLOSE), row.symbol);
  // The rounds each feed wrote that Friday, from its own history on Base.
  const rounds = fixture(WEEKEND_FIXTURES.rounds).feeds.flatMap(feed => feed.rounds.filter(round => round.newYorkDate === "2026-11-27").map(round => round.newYorkTime)).sort();
  assert.equal(rounds.filter(time => time >= "13:00").length, FRIDAY_ROUNDS.afterCoreClose);
  assert.equal(rounds.filter(time => time >= "17:00").length, FRIDAY_ROUNDS.afterLateClose);
  assert.equal(rounds.at(-1), FRIDAY_ROUNDS.lastNewYorkTime);
  // The Morpho oracle around the NVDA feed, on a fork half an hour after that close.
  const run = fixture(WEEKEND_FIXTURES.adapters).runs.find(entry => entry.forkBlock === FRIDAY_ADAPTER_REVERT.forkBlock);
  assert.equal(run.forkBlockTime, FRIDAY_ADAPTER_REVERT.at);
  assert.equal(newYorkStamp(run.forkBlockTime), "Fri 27 Nov, 17:30 New York");
  assert.deepEqual(run.morphoOracle.strict, { revert: FRIDAY_ADAPTER_REVERT.error, args: [String(FRIDAY_ADAPTER_REVERT.state), String(Date.parse(MONDAY_OPEN) / 1000)] });
  assert.equal(run.guard.state, "EarlyClose");
});

test("Saturday's indicative value is the one the contract returned on the fork, to the unit", () => {
  const run = fixture(WEEKEND_FIXTURES.indicative).runs.find(entry => entry.forkBlock === SATURDAY_INDICATIVE.forkBlock);
  assert.equal(run.forkBlockTime, SATURDAY_INDICATIVE.at);
  assert.equal(run.contract.indicativeStatus.status, "ok");
  assert.equal(run.contract.indicativeStatus.value, SATURDAY_INDICATIVE.value8);
  assert.equal(run.contract.indicativeStatus.frozenNav, SATURDAY_INDICATIVE.frozenNav8);
  assert.equal(run.app.indicative.gapBps, SATURDAY_INDICATIVE.gapBps);
  assert.equal(run.app.indicative.value8, SATURDAY_INDICATIVE.value8, "the app's own arithmetic gave the same");
  assert.equal(run.app.indicative.windowSeconds, SATURDAY_INDICATIVE.windowMinutes * 60);
  assert.equal(run.contract.sessionAwareValue.source, "IndicativeTwap");
  assert.equal(marketSession(SATURDAY_INDICATIVE.at).reason, "weekend");
  assert.match(run.contract.description, /indicative \(DEX TWAP\)$/);
});

test("Monday: 37 minutes after the open every feed had updated again and every pool was back inside 1%, as the API served it", () => {
  const served = MONDAY.response;
  assert.equal(served.readAt, MONDAY_READ_AT);
  assert.equal(served.state, "live");
  assert.equal(served.stale, false);
  assert.equal(served.frozenSince, null);
  assert.equal(served.indicative, null, "no indicative value while the session is open");
  assert.deepEqual(served.session, { open: true, reason: null, holiday: null, nextOpenAt: MONDAY_OPEN, closesAt: "2026-12-01T01:00:00.000Z" });
  assert.deepEqual({ feeds: served.feeds.blockNumber, pools: served.pools.blockNumber }, MONDAY_BLOCKS);
  // Read in the session, by the app's calendar, 37 minutes after it opened.
  assert.equal(marketSession(MONDAY_READ_AT).open, true);
  assert.equal(span(MONDAY_OPEN, MONDAY_READ_AT), "37 min");
  assert.equal(utcStamp(MONDAY_READ_AT), "Mon 30 Nov, 09:37 UTC");
  for (const row of WEEKEND_ROWS) {
    const read = served.constituents.find(entry => entry.symbol === row.symbol);
    assert.deepEqual(row.monday, { navMicros: read.navMicros, feedUpdatedAt: read.feedUpdatedAt, poolMicros: read.poolMicros, gapBps: read.gapBps }, row.symbol);
    assert.equal(read.pool, STOCK_POOLS.find(pool => pool.symbol === row.symbol).pool, `${row.symbol} is the pinned pool`);
    assert.equal(differenceBps(BigInt(read.poolMicros), BigInt(read.navMicros)), row.monday.gapBps, `${row.symbol}: the gap follows from the two prices`);
    assert.equal(row.navMoveBps, differenceBps(BigInt(read.navMicros), BigInt(row.navMicros)));
    // Each feed had updated since the weekend, after Sunday's reading and before this one, and its answer had moved.
    assert.ok(Date.parse(read.feedUpdatedAt) > Date.parse(SUNDAY_READ_AT) && Date.parse(read.feedUpdatedAt) < Date.parse(MONDAY_READ_AT), `${row.symbol} updated again`);
    assert.notEqual(read.navMicros, row.navMicros, `${row.symbol}: a new answer`);
    assert.ok(Math.abs(row.monday.gapBps) < POOL_TOLERANCE.navBps, `${row.symbol} inside 1%`);
  }
  // The oldest of the seven latest updates is AAPLc's, at the minute the feeds' week begins: Sunday 20:00 New York.
  assert.equal(MONDAY_FEEDS_OLDEST_UPDATE, WEEKEND_ROWS.find(row => row.symbol === "AAPLc").monday.feedUpdatedAt);
  assert.equal(newYorkStamp(MONDAY_FEEDS_OLDEST_UPDATE), "Sun 29 Nov, 20:00 New York");
  assert.equal(marketSession(MONDAY_FEEDS_OLDEST_UPDATE, "feed_hours").open, true);
  assert.equal(marketSession(MONDAY_FEEDS_OLDEST_UPDATE).open, false, "US trading hours had not begun; the feed hours had");
  assert.equal(utcClock(MONDAY_FEEDS_NEWEST_UPDATE), "09:27 UTC");
  const worst = widest(WEEKEND_ROWS.map(row => ({ symbol: row.symbol, gapBps: row.monday.gapBps })));
  assert.deepEqual(worst, { symbol: "METAc", gapBps: -32.61 });
  assert.equal(WEEKEND_ROWS.filter(row => row.monday.gapBps < 0).length, 7);
  assert.deepEqual(MONDAY_BASKET, { unitsFixedAt: served.basket.unitsFixedAt, navMicros: served.basket.navMicros, dexMicros: served.basket.dexMicros, gapBps: served.basket.gapBps });
  assert.equal(served.basket.state, "live");
  assert.ok(Math.abs(MONDAY_BASKET.gapBps) < POOL_TOLERANCE.navBps);
});

test("Monday: the publisher's first NAV record on Base Sepolia is the registry's own event, after the deploy's seed record", () => {
  assert.equal(RECORDS.chainId, 84532);
  assert.deepEqual(MONDAY_REGISTRY, { address: RECORDS.registry, chainId: RECORDS.chainId, deployedBlock: RECORDS.fromBlock });
  // The registry of the story is the one the app pins and the deployment record names.
  const record = fixture("onchain/deployments/base-sepolia.json");
  assert.equal(record.contracts.GrabitNavRegistry.address, MONDAY_REGISTRY.address);
  assert.equal(record.contracts.GrabitNavRegistry.block, MONDAY_REGISTRY.deployedBlock);
  assert.equal(BASE_SEPOLIA_DEPLOYMENT.registry, MONDAY_REGISTRY.address.toLowerCase());
  assert.equal(RECORDS.navPublished.length, 2, "two records in the registry's first 33 minutes");
  const [seed, first] = RECORDS.navPublished;
  assert.deepEqual(MONDAY_SEED_RECORD, { effectiveAt: seed.effectiveAt, navMicros: seed.navPerShareMicros, blockNumber: seed.blockNumber, transactionHash: seed.transactionHash });
  assert.deepEqual(MONDAY_FIRST_RECORD, { effectiveAt: first.effectiveAt, minedAt: first.blockTime, navMicros: first.navPerShareMicros, blockNumber: first.blockNumber, transactionHash: first.transactionHash });
  // Both were sent by the relayer's key, the registry's publisher; the seed record is the deploy's.
  for (const entry of RECORDS.navPublished) assert.equal(entry.from, record.relayer.toLowerCase());
  assert.ok(seed.blockNumber > MONDAY_REGISTRY.deployedBlock && first.blockNumber > seed.blockNumber);
  // The status API served that record two minutes later, confirmed, with every gate passing.
  assert.equal(RECORDS.status.nav.transactionHash, MONDAY_FIRST_RECORD.transactionHash);
  assert.equal(RECORDS.status.nav.effectiveAt, MONDAY_FIRST_RECORD.effectiveAt);
  assert.equal(RECORDS.status.nav.perShareMicros, MONDAY_FIRST_RECORD.navMicros);
  assert.equal(RECORDS.status.cycle.outcome, "recorded");
  assert.equal(RECORDS.status.cycle.publication.status, "confirmed");
  assert.deepEqual(RECORDS.status.cycle.blockers, []);
  assert.ok(RECORDS.status.gates.length === 6 && RECORDS.status.gates.every(gate => gate.state === "pass"));
  // In the session, after the open, and the NAV the gauge showed two minutes later for the same units.
  assert.equal(marketSession(MONDAY_FIRST_RECORD.effectiveAt).open, true);
  assert.equal(utcStamp(MONDAY_FIRST_RECORD.effectiveAt), "Mon 30 Nov, 09:35 UTC");
  assert.ok(Date.parse(MONDAY_FIRST_RECORD.effectiveAt) > Date.parse(MONDAY_OPEN));
  assert.equal(MONDAY_FIRST_RECORD.navMicros, MONDAY_BASKET.navMicros);
});

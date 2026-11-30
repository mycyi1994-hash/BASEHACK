/**
 * One recorded weekend on Base, for the story page (/weekend): Friday 27 to Monday 30 November 2026.
 * Every figure here is copied from a file in fixtures/base-tokenized-stocks/ and
 * tests/weekend-record.test.mjs compares each one with its file, so the page shows no number that
 * was not read from Base:
 *
 *   - chainlink-feeds-read.json: `latestRoundData()` of the seven Coinbase NAV feeds, read
 *     2026-11-28T05:32:08Z (Saturday). Each feed's answer and the time it last updated, on Friday.
 *   - pools-onchain-read.json: `slot0()` of each stock's deepest Aerodrome Slipstream pool, read
 *     2026-11-28T06:28:45Z (Saturday). The price is computed from sqrtPriceX96 as the app does.
 *   - feed-nav-fork-run.json: GrabitFeedNav on a Base mainnet fork, with its clock set one second past
 *     the oldest feed's 24 h 15 min limit (Saturday 15:32:50 UTC): `navStatus()` StaleFeed.
 *   - dex-gauge-2026-11-29.json: GET /api/v1/mag7/dex-gauge on the deployed app, served
 *     2026-11-29T16:41:39Z (Sunday): the same seven feeds and pools, read again.
 *   - nyse-holidays.json: NYSE's calendar, with the early close on Friday 27 November 2026.
 *   - indicative-fork-run.json: GrabitIndicativeNav on a Base mainnet fork at block 63438124
 *     (Saturday 15:00 UTC): a basket fixed at $100 at that block, valued at the seven pools'
 *     30-minute average prices. Indicative, not a NAV.
 *   - feed-rounds-history.json: every round of the seven feeds from 15 to 27 November 2026.
 *   - guard-adapters-fork-run.json: the session guard's Morpho oracle around the Coinbase NVDA feed on
 *     a fork at block 63141124 (Friday 22:30 UTC, 17:30 New York): its price read reverts MarketClosed.
 *   - dex-gauge-2026-11-30.json: GET /api/v1/mag7/dex-gauge on the deployed app, served
 *     2026-11-30T09:37:52Z (Monday, 37 minutes after the session opened): the feeds updating again
 *     and the pools back beside them.
 *   - nav-first-records-2026-11-30.json: the NavPublished events of GrabitNavRegistry on Base
 *     Sepolia from its deployment that Monday morning, read with eth_getLogs, and what
 *     GET /api/v1/status served: the publisher's first record.
 */
import { FEED_MAX_AGE_MS } from "../stocks/chainlink-prices";
import { closedMarketFeePips, OPEN_MIN_FEE_PIPS } from "../stocks/closed-market";
import { marketSession } from "../stocks/market-session";
import { differenceBps, poolPriceMicros } from "../stocks/pool-prices";

export const WEEKEND_FIXTURES = {
  feeds: "fixtures/base-tokenized-stocks/chainlink-feeds-read.json",
  pools: "fixtures/base-tokenized-stocks/pools-onchain-read.json",
  forkRun: "fixtures/base-tokenized-stocks/feed-nav-fork-run.json",
  sunday: "fixtures/base-tokenized-stocks/dex-gauge-2026-11-29.json",
  holidays: "fixtures/base-tokenized-stocks/nyse-holidays.json",
  indicative: "fixtures/base-tokenized-stocks/indicative-fork-run.json",
  rounds: "fixtures/base-tokenized-stocks/feed-rounds-history.json",
  adapters: "fixtures/base-tokenized-stocks/guard-adapters-fork-run.json",
  monday: "fixtures/base-tokenized-stocks/dex-gauge-2026-11-30.json",
  records: "fixtures/base-tokenized-stocks/nav-first-records-2026-11-30.json",
} as const;

/** When each recording was made (UTC). */
export const SATURDAY_FEEDS_READ_AT = "2026-11-28T05:32:08.239Z";
export const SATURDAY_POOLS_READ_AT = "2026-11-28T06:28:45.721Z";
export const SUNDAY_READ_AT = "2026-11-29T16:41:39.025Z";
export const SUNDAY_BLOCKS = { feeds: 63900611, pools: 63900592 } as const;
export const MONDAY_READ_AT = "2026-11-30T09:37:52.713Z";
export const MONDAY_BLOCKS = { feeds: 64205481, pools: 64205483 } as const;
/** The fork run: GrabitFeedNav asked one second after the oldest feed (AAPLc) passed 24 h 15 min. */
export const FORK_STALE_CHECK = { at: "2026-11-28T15:32:50.000Z", status: "StaleFeed", symbol: "AAPLc", forkBlock: 63287574 } as const;

/**
 * The indicative value contract on a fork of Base at Saturday 15:00 UTC: MAG7's units (a basket fixed
 * at $100 at that block) at each pool's 30-minute average price, beside the same units at the feeds'
 * last answers, with 8 decimals as the contract returns them. Indicative, a DEX price and not a NAV.
 */
export const SATURDAY_INDICATIVE = { forkBlock: 63438124, at: "2026-11-28T15:00:00.000Z", windowMinutes: 30, value8: "9959826560", frozenNav8: "10000000005", gapBps: -40.17 } as const;
/**
 * Friday's last round of any of the seven feeds, and how many rounds they wrote that day after NYSE's
 * 13:00 early close and after 17:00 New York, when its late trading sessions ended.
 */
/** The Morpho oracle's strict read on a fork at Friday 17:30 New York: MarketClosed(EarlyClose, Monday's open). */
export const FRIDAY_ADAPTER_REVERT = { forkBlock: 63141124, at: "2026-11-27T22:30:00.000Z", error: "MarketClosed", state: 6 } as const;
export const FRIDAY_ROUNDS = { afterCoreClose: 5, afterLateClose: 0, lastNewYorkTime: "14:27" } as const;

type Recorded = {
  symbol: string;
  /** The feed's answer in micros of a dollar, the same on Saturday and on Sunday. */
  navMicros: string;
  /** The feed's last update, on Friday 27 Nov 2026; unchanged in Sunday's read. */
  feedUpdatedAt: string;
  /** The pool's sqrtPriceX96 from Saturday's slot0. */
  saturdaySqrtPriceX96: string;
  /** The pool's price in Sunday's read, in micros. */
  sundayPoolMicros: string;
  /** Sunday's gap as the API served it, in basis points. */
  sundayGapBps: number;
  /** Monday's read, as the API served it: the feed's new answer, its latest update, the pool's price and the gap. */
  monday: { navMicros: string; feedUpdatedAt: string; poolMicros: string; gapBps: number };
};

const RECORDED: readonly Recorded[] = [
  { symbol: "AAPLc", navMicros: "358328714", feedUpdatedAt: "2026-11-27T15:17:49.000Z", saturdaySqrtPriceX96: "0x872592641417ab27e4f1a55f", sundayPoolMicros: "359973146", sundayGapBps: 45.89, monday: { navMicros: "358794553", feedUpdatedAt: "2026-11-30T01:00:18.000Z", poolMicros: "358352366", gapBps: -12.32 } },
  { symbol: "MSFTc", navMicros: "494900000", feedUpdatedAt: "2026-11-27T19:27:40.000Z", saturdaySqrtPriceX96: "0x73192aaf05e660adbcd6a267", sundayPoolMicros: "496587956", sundayGapBps: 34.1, monday: { navMicros: "493763295", feedUpdatedAt: "2026-11-30T08:50:47.000Z", poolMicros: "493179002", gapBps: -11.83 } },
  { symbol: "NVDAc", navMicros: "149611438", feedUpdatedAt: "2026-11-27T18:35:16.000Z", saturdaySqrtPriceX96: "0xd23cfc9a96aef6bf3d72911b", sundayPoolMicros: "151562041", sundayGapBps: 130.37, monday: { navMicros: "149525392", feedUpdatedAt: "2026-11-30T09:27:31.000Z", poolMicros: "149365766", gapBps: -10.67 } },
  { symbol: "AMZNc", navMicros: "254454000", feedUpdatedAt: "2026-11-27T16:04:11.000Z", saturdaySqrtPriceX96: "0xa084f6cbc7694a7f7d45ffb0", sundayPoolMicros: "256178246", sundayGapBps: 67.76, monday: { navMicros: "256976000", feedUpdatedAt: "2026-11-30T09:15:30.000Z", poolMicros: "256571009", gapBps: -15.75 } },
  { symbol: "METAc", navMicros: "628817256", feedUpdatedAt: "2026-11-27T17:03:12.000Z", saturdaySqrtPriceX96: "0x664fe262528c92bf9fcc4117", sundayPoolMicros: "631131326", sundayGapBps: 36.8, monday: { navMicros: "637077686", feedUpdatedAt: "2026-11-30T05:02:20.000Z", poolMicros: "634999605", gapBps: -32.61 } },
  { symbol: "TSLAc", navMicros: "398777000", feedUpdatedAt: "2026-11-27T18:41:08.000Z", saturdaySqrtPriceX96: "0x803c897ad971b6ed10dbda4e", sundayPoolMicros: "402853990", sundayGapBps: 102.23, monday: { navMicros: "406875000", feedUpdatedAt: "2026-11-30T09:15:17.000Z", poolMicros: "406801273", gapBps: -1.81 } },
  { symbol: "GOOGLc", navMicros: "276029056", feedUpdatedAt: "2026-11-27T18:02:55.000Z", saturdaySqrtPriceX96: "0x9a5fa45ef6e6580000000000", sundayPoolMicros: "279325572", sundayGapBps: 119.42, monday: { navMicros: "279605712", feedUpdatedAt: "2026-11-30T04:10:56.000Z", poolMicros: "278762392", gapBps: -30.16 } },
];

export type WeekendRow = {
  symbol: string;
  navMicros: string;
  feedUpdatedAt: string;
  saturday: { poolMicros: string; gapBps: number };
  sunday: { poolMicros: string; gapBps: number };
  /** How far the pool moved between the two readings while the feed did not, in basis points. */
  poolMoveBps: number;
  /** Monday's read, 37 minutes into the session: the feed updating again and the pool beside it. */
  monday: { navMicros: string; feedUpdatedAt: string; poolMicros: string; gapBps: number };
  /** How far the feed's answer moved from Friday's to Monday's, in basis points. */
  navMoveBps: number;
};

/** The seven stocks with both readings: Saturday's pool price from its slot0, Sunday's as served. */
export const WEEKEND_ROWS: readonly WeekendRow[] = RECORDED.map(row => {
  const saturdayPool = poolPriceMicros(BigInt(row.saturdaySqrtPriceX96), true);
  return {
    symbol: row.symbol,
    navMicros: row.navMicros,
    feedUpdatedAt: row.feedUpdatedAt,
    saturday: { poolMicros: saturdayPool.toString(), gapBps: differenceBps(saturdayPool, BigInt(row.navMicros)) },
    sunday: { poolMicros: row.sundayPoolMicros, gapBps: row.sundayGapBps },
    poolMoveBps: differenceBps(BigInt(row.sundayPoolMicros), saturdayPool),
    monday: row.monday,
    navMoveBps: differenceBps(BigInt(row.monday.navMicros), BigInt(row.navMicros)),
  };
});

/** The row whose pool is furthest from its feed, either way. */
export function widest<T extends { gapBps: number }>(rows: readonly T[]): T {
  return rows.reduce((a, b) => (Math.abs(b.gapBps) > Math.abs(a.gapBps) ? b : a));
}

const times = WEEKEND_ROWS.map(row => Date.parse(row.feedUpdatedAt));
/** The first and the last of the seven feeds' final updates on Friday. */
export const FEEDS_FIRST_UPDATE = new Date(Math.min(...times)).toISOString();
export const FEEDS_LAST_UPDATE = new Date(Math.max(...times)).toISOString();
/** When the last-updated feed passes 24 h 15 min, after which GrabitFeedNav refuses every one of the seven. */
export const ALL_FEEDS_STALE_AT = new Date(Math.max(...times) + FEED_MAX_AGE_MS).toISOString();

/**
 * Friday's session close and Monday's open, by the app's calendar (the same one GrabitSessionGuard
 * computes), asked of the calendar itself: the close of the session that was open at 10:00 New York
 * on Friday, and the next open after Sunday's reading.
 */
export const FRIDAY_CLOSE = marketSession("2026-11-27T15:00:00.000Z").closesAt as string;
export const MONDAY_OPEN = marketSession(SUNDAY_READ_AT).nextOpenAt as string;

/**
 * The closed-market fee the weekend-aware pools would charge at Sunday's reading for a swap away from
 * a NAV record taken at Friday's close, and the fee back toward it. The pools are not deployed, so
 * this is the rule applied to the recorded times, not a fee anyone paid.
 */
export const SUNDAY_RULE = {
  recordAgeSeconds: Math.floor((Date.parse(SUNDAY_READ_AT) - Date.parse(FRIDAY_CLOSE)) / 1000),
  awayFeePips: closedMarketFeePips(Math.floor((Date.parse(SUNDAY_READ_AT) - Date.parse(FRIDAY_CLOSE)) / 1000)),
  towardFeePips: OPEN_MIN_FEE_PIPS,
} as const;

/** Whole hours and minutes between two instants, as "45 h 14 min". */
export function span(fromIso: string, toIso: string): string {
  const minutes = Math.max(0, Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / 60_000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

const mondayTimes = WEEKEND_ROWS.map(row => Date.parse(row.monday.feedUpdatedAt));
/** In Monday's read, the oldest and the newest of the seven feeds' latest updates. */
export const MONDAY_FEEDS_OLDEST_UPDATE = new Date(Math.min(...mondayTimes)).toISOString();
export const MONDAY_FEEDS_NEWEST_UPDATE = new Date(Math.max(...mondayTimes)).toISOString();
/** The basket's units of that morning's fixing at the feeds and at the pools, as the API served them. */
export const MONDAY_BASKET = { unitsFixedAt: "2026-11-30T09:00:03.000Z", navMicros: "99681235", dexMicros: "99517011", gapBps: -16.47 } as const;

/**
 * GrabitNavRegistry on Base Sepolia, deployed that Monday morning (block 65546525), and its first two
 * NavPublished events: the record the deploy run published so the pools could be seeded, and the
 * first record of the app's publisher, taken with every gate passing.
 */
export const MONDAY_REGISTRY = { address: "0x6ca0207434E8c97eE3981AbA9f47DE35245A5760", chainId: 84532, deployedBlock: 65546525 } as const;
export const MONDAY_SEED_RECORD = { effectiveAt: "2026-11-30T09:33:02.000Z", navMicros: "99999993", blockNumber: 65546570, transactionHash: "0x424024137e247c53076f6729a5efdc172ef402d9fdacd069eea726c9022842bd" } as const;
export const MONDAY_FIRST_RECORD = { effectiveAt: "2026-11-30T09:35:05.000Z", minedAt: "2026-11-30T09:35:18.000Z", navMicros: "99681235", blockNumber: 65547247, transactionHash: "0x54de33f8b769ed00dfef4a5282b0697d87c774d5da0ca00f22d210cd79ec0980" } as const;

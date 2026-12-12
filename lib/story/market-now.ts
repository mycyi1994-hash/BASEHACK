/**
 * "Right now": the three facts the home page and the story page lead with, each computed from a real
 * reading and never from a stored or assumed value.
 *
 *   - the US session, from the app's calendar (lib/stocks/market-session.ts, the calendar
 *     GrabitSessionGuard computes on chain) and this browser's clock, with a second word for the
 *     hours the feeds are live ("feed_hours": Sunday 20:00 to Friday 20:00 New York), which run on
 *     overnight while the US session is closed;
 *   - how long the Coinbase NAV feeds have been frozen, from the feeds' own `updatedAt`;
 *   - the widest gap between a stock's Aerodrome pool and its NAV feed.
 *
 * The feeds and pools come from GET /api/v1/mag7/dex-gauge (LIVE, or STALE when the server could only
 * serve an older reading), or from this browser's own read of Base when the API cannot answer. When
 * neither can be read the state is UNAVAILABLE with the reason; nothing is filled in.
 */
import { FEED_MAX_AGE_MS } from "../stocks/chainlink-prices";
import { closedMarketFeePips, OPEN_MIN_FEE_PIPS } from "../stocks/closed-market";
import { COINBASE_STOCKS } from "../stocks/constituents";
import type { GaugeRead } from "../stocks/dex-nav-gauge";
import { marketSession, newYorkInstant, newYorkTime, sessionCloseMinute, type MarketSession } from "../stocks/market-session";

export type NowRow = { symbol: string; navMicros: string; poolMicros: string; gapBps: number; feedUpdatedAt: string };

export type MarketNow =
  | {
    state: "live" | "stale";
    /** When the feeds and pools were read. */
    readAt: string;
    feedsBlock: number;
    /** The newest and the oldest of the seven feeds' last updates. */
    latestFeedUpdate: string;
    oldestFeedUpdate: string;
    rows: NowRow[];
    /** Who read Base: Basegate's server (the public API) or this browser. */
    source: "api" | "browser";
  }
  | { state: "unavailable"; reason: string };

const isIso = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const isMicros = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d*$/.test(value);

function summarise(rows: NowRow[], readAt: string, feedsBlock: number, state: "live" | "stale", source: "api" | "browser"): MarketNow {
  const times = rows.map(row => Date.parse(row.feedUpdatedAt));
  return { state, readAt, feedsBlock, latestFeedUpdate: new Date(Math.max(...times)).toISOString(), oldestFeedUpdate: new Date(Math.min(...times)).toISOString(), rows, source };
}

/** The gauge API's answer, checked field by field: anything missing or malformed is UNAVAILABLE, never a guess. */
export function marketNowFromApi(body: unknown): MarketNow {
  const answer = (body ?? {}) as { state?: unknown; error?: unknown; constituents?: unknown; feeds?: { blockNumber?: unknown }; readAt?: unknown; stale?: unknown };
  if (answer.state === "unavailable" || typeof answer.error === "string") return { state: "unavailable", reason: typeof answer.error === "string" ? answer.error : "The feeds and pools could not be read from Base just now." };
  const malformed: MarketNow = { state: "unavailable", reason: "The gauge API returned an answer this page cannot read." };
  if (!Array.isArray(answer.constituents) || !isIso(answer.readAt) || typeof answer.feeds?.blockNumber !== "number") return malformed;
  const rows: NowRow[] = [];
  for (const stock of COINBASE_STOCKS) {
    const row = (answer.constituents as Partial<NowRow>[]).find(entry => entry?.symbol === stock.symbol);
    if (!row || !isMicros(row.navMicros) || !isMicros(row.poolMicros) || typeof row.gapBps !== "number" || !Number.isFinite(row.gapBps) || !isIso(row.feedUpdatedAt)) return malformed;
    rows.push({ symbol: stock.symbol, navMicros: row.navMicros, poolMicros: row.poolMicros, gapBps: row.gapBps, feedUpdatedAt: row.feedUpdatedAt });
  }
  return summarise(rows, answer.readAt, answer.feeds.blockNumber, answer.stale === true ? "stale" : "live", "api");
}

/** This browser's own read of the feeds and pools (readDexNavGauge), in the same shape. */
export function marketNowFromRead(read: GaugeRead): MarketNow {
  if (read.state === "unavailable") return { state: "unavailable", reason: read.reason };
  return summarise(read.rows.map(row => ({ symbol: row.symbol, navMicros: row.navMicros, poolMicros: row.poolMicros, gapBps: row.gapBps, feedUpdatedAt: row.feedUpdatedAt })), read.pools.blockTime, read.feeds.blockNumber, "live", "browser");
}

/** The stock whose pool is furthest from its feed, either way. */
export function widestGap(rows: readonly NowRow[]): NowRow {
  return rows.reduce((a, b) => (Math.abs(b.gapBps) > Math.abs(a.gapBps) ? b : a));
}

/** "45 h 14 min", "14 min" or "under a minute", with no-break spaces so a number keeps its unit. */
export function durationText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "under a minute";
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

/** What the session is waiting for: the next open while closed, the close while open; null past the calendar. */
export function sessionCountdown(session: MarketSession, now: number): { label: "Opens in" | "Closes in"; at: string; text: string } | null {
  const at = session.open ? session.closesAt : session.nextOpenAt;
  if (!at) return null;
  return { label: session.open ? "Closes in" : "Opens in", at, text: durationText(Date.parse(at) - now) };
}

const CLOSED_WORDS = { weekend: "weekend", holiday: "NYSE holiday", before_open: "before 04:00 New York", after_close: "after 20:00 New York", calendar: "past the calendar", early_close: "NYSE early close, after 17:00 New York" } as const;
/** "Open" or "Closed · weekend". */
export const sessionWord = (session: MarketSession) => session.open ? "Open" : `Closed · ${session.reason === "holiday" && session.holiday ? session.holiday : CLOSED_WORDS[session.reason ?? "calendar"]}`;

/**
 * The guard's other session mode beside the US session: whether the NAV feeds' own hours are open
 * now (Sunday 20:00 to Friday 20:00 New York, holidays and early closes apart), and until or from when.
 */
export function feedHoursLine(now: number, formatTime: (iso: string) => string = iso => iso): string {
  const feeds = marketSession(now, "feed_hours");
  if (feeds.open) return `Feed hours: live${feeds.closesAt ? ` until ${formatTime(feeds.closesAt)}` : ""}`;
  return `Feed hours: closed${feeds.nextOpenAt ? `, live again ${formatTime(feeds.nextOpenAt)}` : ""}`;
}

/**
 * The feeds in one headline, from their own hours and their own update times, not from the US session:
 * while the session is open, how long since the newest update; on a weeknight, when the session is
 * closed and the feeds still update (FeedHours: Sunday 20:00 to Friday 20:00 New York), that they are
 * live; only while the feeds' own hours are closed (the weekend, a holiday, after an early close),
 * frozen for how long.
 */
export function feedsHeadline(session: MarketSession, latestFeedUpdate: string, now: number): string {
  const age = durationText(now - Date.parse(latestFeedUpdate));
  if (session.open) return `Last update ${age} ago`;
  return feedsLiveNow(now) ? "US session closed; feeds live (24/5)" : `Frozen for ${age}`;
}

/** Whether the NAV feeds' own hours are open at `now` (the guard's FeedHours mode). */
export const feedsLiveNow = (now: number): boolean => marketSession(now, "feed_hours").open;

/**
 * What the feeds do while the US session is closed, for the notice on every screen: on a weeknight
 * they keep updating and only the record stops; over a weekend, a holiday or after an early close
 * they do not update until the session reopens.
 */
export function closedFeedsSentence(now: number, formatTime: (iso: string) => string = iso => iso): string {
  const feeds = marketSession(now, "feed_hours");
  if (feeds.open) return "Basegate records a NAV only in the US session; the Coinbase NAV feeds still update tonight.";
  // The feeds' own hours start again the evening before the next trading day (Sunday 20:00 New York after a weekend).
  return `The Coinbase NAV feeds are frozen${feeds.nextOpenAt ? ` until ${formatTime(feeds.nextOpenAt)}` : ""}, and no NAV is recorded until the session reopens.`;
}

/** The line under the feeds' update times: what the feeds do until the next US session. */
export function feedsDetail(session: MarketSession, latestFeedUpdate: string, now: number, formatTime: (iso: string) => string = iso => iso): string {
  if (session.open) return "";
  const feeds = marketSession(now, "feed_hours");
  if (feeds.open) return ` Last update ${durationText(now - Date.parse(latestFeedUpdate))} ago: the feeds keep updating overnight, and Basegate records a NAV only in the US session.`;
  return ` They hold those values until the feeds resume${feeds.nextOpenAt ? `, ${formatTime(feeds.nextOpenAt)}` : ""}.`;
}

/**
 * The most recent session close at or before `now`, by the app's calendar: the last moment a NAV
 * record could have been taken. Null when none is found in the two weeks before (past the calendar).
 */
export function lastSessionClose(now: number): string | null {
  const today = newYorkTime(new Date(now)).date;
  const [year, month, day] = today.split("-").map(Number);
  for (let back = 0; back < 14; back += 1) {
    const date = new Date(Date.UTC(year, month - 1, day - back)).toISOString().slice(0, 10);
    let close: Date;
    // 20:00 New York, or 17:00 on an NYSE early-close day.
    try { close = newYorkInstant(date, sessionCloseMinute(date)); } catch { continue; }
    // A trading day's session is open one minute before its close.
    if (close.getTime() <= now && marketSession(close.getTime() - 60_000).open) return close.toISOString();
  }
  return null;
}

export type PrimitiveNow = { id: "session-guard" | "feed-nav" | "weekend-pools" | "session-options"; name: string; text: string };

/**
 * What each primitive's rule gives at `now`, from the session and the feeds' update times. These are
 * the contracts' rules applied to a live reading; whether a contract is deployed is said beside it.
 */
export function primitivesNow(session: MarketSession, now: number, oldestFeedUpdate: string | null, formatTime: (iso: string) => string = iso => iso): PrimitiveNow[] {
  const reopens = session.nextOpenAt ? formatTime(session.nextOpenAt) : null;
  const guard = session.open
    ? "A strict read returns the feed’s answer: the session is open."
    : `A strict read reverts MarketClosed${reopens ? `, with the next open (${reopens})` : ""}, so a contract that settles through it cannot use ${feedsLiveNow(now) ? "a price from outside US trading hours (a guard in feed-hours mode stays open tonight, while the feeds update)" : "the frozen price"}.`;
  const feedAge = oldestFeedUpdate ? now - Date.parse(oldestFeedUpdate) : null;
  const feedNav = feedAge === null
    ? "Needs the feeds’ update times, which could not be read just now."
    : feedAge > FEED_MAX_AGE_MS
      ? `Refuses to answer: the oldest of the seven feeds last updated ${durationText(feedAge)} ago, past the 24 h 15 min limit.`
      : `Answers: every one of the seven feeds has updated within 24 h 15 min (the oldest ${durationText(feedAge)} ago).`;
  const close = session.open ? null : lastSessionClose(now);
  const fee = (pips: number) => `${(pips / 10_000).toFixed(2)}%`;
  const pools = session.open
    ? "The normal fee applies: 0.30% after each NAV record, rising to 1.00% over its hour."
    : close
      ? `Example: for a NAV record taken at the last close (${formatTime(close)}), a swap away from it pays ${fee(closedMarketFeePips(Math.floor((now - Date.parse(close)) / 1000)))} now and a swap back toward it ${fee(OPEN_MIN_FEE_PIPS)}.`
      : "The closed-market rule applies: 1% rising to 5% away from the last NAV, 0.30% back toward it.";
  const options = session.open
    ? "An epoch that expires now settles on the next NAV record; one is taken every five minutes while the session is open."
    : `An epoch that expires now waits: it settles on the first NAV record after the market reopens${reopens ? ` (${reopens})` : ""}, not on ${feedsLiveNow(now) ? "an off-hours price" : "the frozen feed"}.`;
  return [
    { id: "session-guard", name: "Session Guard", text: guard },
    { id: "feed-nav", name: "Basket NAV feed", text: feedNav },
    { id: "weekend-pools", name: "Weekend-aware pools", text: pools },
    { id: "session-options", name: "Session-settled options", text: options },
  ];
}

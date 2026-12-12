// "Right now" on the home page and the story page (lib/story/market-now.ts): the session, how long the
// feeds have been frozen and the widest pool-to-feed gap, each from a real reading or UNAVAILABLE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { marketSession } from "../lib/stocks/market-session.ts";
import { closedFeedsSentence, durationText, feedHoursLine, feedsDetail, feedsHeadline, feedsLiveNow, lastSessionClose, marketNowFromApi, marketNowFromRead, primitivesNow, sessionCountdown, sessionWord, widestGap } from "../lib/story/market-now.ts";

// A real answer of GET /api/v1/mag7/dex-gauge, recorded on Sunday 29 Nov 2026.
const SERVED = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/dex-gauge-2026-11-29.json", import.meta.url), "utf8")).response;
const text = (value) => value.replaceAll("\u00a0", " ");

test("the gauge API's answer becomes a reading: its time, its block, the feeds' newest and oldest updates and the seven rows", () => {
  const now = marketNowFromApi(SERVED);
  assert.equal(now.state, "live");
  assert.equal(now.source, "api");
  assert.equal(now.readAt, "2026-11-29T16:41:39.025Z");
  assert.equal(now.feedsBlock, 63900611);
  assert.equal(now.latestFeedUpdate, "2026-11-27T19:27:40.000Z");
  assert.equal(now.oldestFeedUpdate, "2026-11-27T15:17:49.000Z");
  assert.deepEqual(now.rows.map(row => row.symbol), ["AAPLc", "MSFTc", "NVDAc", "AMZNc", "METAc", "TSLAc", "GOOGLc"]);
  assert.deepEqual(widestGap(now.rows), { symbol: "NVDAc", navMicros: "149611438", poolMicros: "151562041", gapBps: 130.37, feedUpdatedAt: "2026-11-27T18:35:16.000Z" });
  // A reading the server could only serve from its ten-minute store is STALE, with the same figures.
  assert.equal(marketNowFromApi({ ...SERVED, stale: true }).state, "stale");
  // The widest gap is the furthest either way, not the highest.
  assert.equal(widestGap([{ symbol: "A", gapBps: 40 }, { symbol: "B", gapBps: -90 }, { symbol: "C", gapBps: 60 }]).symbol, "B");
});

test("an answer that is an error, incomplete or malformed is UNAVAILABLE with a reason, never a partial reading", () => {
  assert.deepEqual(marketNowFromApi({ error: "The NAV feeds on Base could not be read: HTTP 429", code: "gauge_unavailable", state: "unavailable" }), { state: "unavailable", reason: "The NAV feeds on Base could not be read: HTTP 429" });
  const malformed = "The gauge API returned an answer this page cannot read.";
  for (const body of [null, {}, "nope", { ...SERVED, constituents: SERVED.constituents.slice(1) }, { ...SERVED, readAt: "yesterday" }, { ...SERVED, feeds: {} },
    { ...SERVED, constituents: SERVED.constituents.map((row, index) => index === 2 ? { ...row, poolMicros: "0" } : row) },
    { ...SERVED, constituents: SERVED.constituents.map((row, index) => index === 4 ? { ...row, gapBps: "36.8" } : row) },
    { ...SERVED, constituents: SERVED.constituents.map((row, index) => index === 0 ? { ...row, feedUpdatedAt: null } : row) }]) {
    assert.deepEqual(marketNowFromApi(body), { state: "unavailable", reason: malformed }, JSON.stringify(body)?.slice(0, 60));
  }
});

test("the browser's own read gives the same shape, and its failure the reason", () => {
  assert.deepEqual(marketNowFromRead({ state: "unavailable", reason: "The Base pools could not be read: timeout" }), { state: "unavailable", reason: "The Base pools could not be read: timeout" });
  const rows = SERVED.constituents.map(({ symbol, token, pool, feed, navMicros, poolMicros, gapBps, feedUpdatedAt }) => ({ symbol, token, pool, feed, navMicros, poolMicros, gapBps, feedUpdatedAt }));
  const read = marketNowFromRead({ state: "frozen", session: SERVED.session, frozenSince: SERVED.frozenSince, feeds: { blockNumber: 63900611, blockTime: SERVED.feeds.blockTime }, pools: { blockNumber: 63900592, blockTime: SERVED.pools.blockTime }, rows, basket: { state: "unavailable", reason: "none" } });
  assert.equal(read.state, "live");
  assert.equal(read.source, "browser");
  assert.equal(read.readAt, SERVED.pools.blockTime);
  assert.deepEqual(read.rows, marketNowFromApi(SERVED).rows);
});

test("the session tile: open or why it is closed, and the time to the next open or close", () => {
  const sunday = Date.parse("2026-11-29T16:45:00.000Z");
  assert.equal(sessionWord(marketSession(sunday)), "Closed · weekend");
  assert.deepEqual({ ...sessionCountdown(marketSession(sunday), sunday), text: text(sessionCountdown(marketSession(sunday), sunday).text) }, { label: "Opens in", at: "2026-11-30T09:00:00.000Z", text: "16 h 15 min" });
  const monday = Date.parse("2026-11-30T15:30:00.000Z");
  assert.equal(sessionWord(marketSession(monday)), "Open");
  assert.deepEqual({ ...sessionCountdown(marketSession(monday), monday), text: text(sessionCountdown(marketSession(monday), monday).text) }, { label: "Closes in", at: "2026-12-01T01:00:00.000Z", text: "9 h 30 min" });
  assert.equal(sessionWord(marketSession("2026-11-26T15:00:00.000Z")), "Closed · Thanksgiving Day");
  assert.equal(sessionWord(marketSession("2026-12-01T02:00:00.000Z")), "Closed · after 20:00 New York");
  assert.equal(sessionWord(marketSession("2026-12-01T08:00:00.000Z")), "Closed · before 04:00 New York");
  // Past the calendar there is no reopening time to count down to.
  assert.equal(sessionCountdown(marketSession("2029-01-03T15:00:00.000Z"), Date.parse("2029-01-03T15:00:00.000Z")), null);
  assert.equal(sessionWord(marketSession("2029-01-03T15:00:00.000Z")), "Closed · past the calendar");
  assert.equal(sessionWord(marketSession("2026-11-27T22:30:00.000Z")), "Closed · NYSE early close, after 17:00 New York");
  // The feeds' own hours beside it: live overnight and from Sunday 20:00 New York, closed on a Saturday.
  assert.equal(feedHoursLine(Date.parse("2026-12-01T02:00:00.000Z")), "Feed hours: live until 2026-12-05T01:00:00.000Z");
  assert.equal(feedHoursLine(sunday), "Feed hours: closed, live again 2026-11-30T01:00:00.000Z");
  assert.equal(feedHoursLine(Date.parse("2026-11-30T01:00:00.000Z")), "Feed hours: live until 2026-12-05T01:00:00.000Z");
  assert.equal(feedHoursLine(Date.parse("2029-01-03T15:00:00.000Z")), "Feed hours: closed");
  assert.equal(text(durationText(59_000)), "under a minute");
  assert.equal(text(durationText(14 * 60_000)), "14 min");
  assert.equal(text(durationText(-5)), "under a minute");
});

test("the feeds tile: frozen for how long while closed, how long since the newest update while open", () => {
  const sunday = Date.parse("2026-11-29T16:41:39.000Z");
  assert.equal(text(feedsHeadline(marketSession(sunday), "2026-11-27T19:27:40.000Z", sunday)), "Frozen for 45 h 13 min");
  const monday = Date.parse("2026-11-30T15:30:00.000Z");
  assert.equal(text(feedsHeadline(marketSession(monday), "2026-11-30T15:18:00.000Z", monday)), "Last update 12 min ago");
});

test("the last session close is found from the calendar, across a weekend and a holiday", () => {
  // Friday 27 Nov 2026 was an NYSE early close: the session ended at 17:00 New York, 22:00 UTC.
  assert.equal(lastSessionClose(Date.parse("2026-11-29T16:45:00.000Z")), "2026-11-27T22:00:00.000Z", "Sunday: Friday's early close");
  assert.equal(lastSessionClose(Date.parse("2026-11-27T21:59:00.000Z")), "2026-11-26T01:00:00.000Z", "Friday in session: Wednesday's close, Thursday being Thanksgiving");
  assert.equal(lastSessionClose(Date.parse("2026-11-27T22:00:00.000Z")), "2026-11-27T22:00:00.000Z", "the moment of the early close");
  assert.equal(lastSessionClose(Date.parse("2026-12-01T02:00:00.000Z")), "2026-12-01T01:00:00.000Z", "Monday after the close");
  assert.equal(lastSessionClose(Date.parse("2028-03-01T12:00:00.000Z")), "2028-03-01T01:00:00.000Z", "2028 is in the calendar");
  assert.equal(lastSessionClose(Date.parse("2029-03-01T12:00:00.000Z")), null, "past the calendar");
});

test("what each primitive's rule gives now, closed and open, fresh and stale", () => {
  const sunday = Date.parse("2026-11-29T16:45:00.000Z");
  const closed = Object.fromEntries(primitivesNow(marketSession(sunday), sunday, "2026-11-27T15:17:49.000Z").map(rule => [rule.id, text(rule.text)]));
  assert.deepEqual(Object.keys(closed), ["session-guard", "feed-nav", "weekend-pools", "session-options"]);
  assert.equal(closed["session-guard"], "A strict read reverts MarketClosed, with the next open (2026-11-30T09:00:00.000Z), so a contract that settles through it cannot use the frozen price.");
  assert.equal(closed["feed-nav"], "Refuses to answer: the oldest of the seven feeds last updated 49 h 27 min ago, past the 24 h 15 min limit.");
  assert.equal(closed["weekend-pools"], "Example: for a NAV record taken at the last close (2026-11-27T22:00:00.000Z), a swap away from it pays 5.00% now and a swap back toward it 0.30%.");
  assert.match(closed["session-options"], /waits: it settles on the first NAV record after the market reopens \(2026-11-30T09:00:00\.000Z\), not on the frozen feed\./);
  // Three hours after a close the fee is still on its way from 1% to 5%.
  const evening = Date.parse("2026-12-01T04:00:00.000Z");
  assert.match(text(primitivesNow(marketSession(evening), evening, "2026-11-30T20:00:00.000Z").find(rule => rule.id === "weekend-pools").text), /a swap away from it pays 1\.50% now and a swap back toward it 0\.30%\./);
  // Open, with fresh feeds: each rule lets the price through.
  const monday = Date.parse("2026-11-30T15:30:00.000Z");
  const open = Object.fromEntries(primitivesNow(marketSession(monday), monday, "2026-11-30T14:00:00.000Z").map(rule => [rule.id, text(rule.text)]));
  assert.match(open["session-guard"], /returns the feed’s answer: the session is open\./);
  assert.match(open["feed-nav"], /^Answers: every one of the seven feeds has updated within 24 h 15 min \(the oldest 1 h 30 min ago\)\.$/);
  assert.match(open["weekend-pools"], /normal fee applies: 0\.30% after each NAV record, rising to 1\.00% over its hour/);
  assert.match(open["session-options"], /settles on the next NAV record/);
  // Open by the calendar is not fresh: at Monday's open the feeds are still Friday's.
  const atOpen = Date.parse("2026-11-30T09:00:30.000Z");
  assert.match(text(primitivesNow(marketSession(atOpen), atOpen, "2026-11-27T15:17:49.000Z").find(rule => rule.id === "feed-nav").text), /^Refuses to answer/);
  // Without a reading of the feeds, nothing is claimed about them.
  assert.match(primitivesNow(marketSession(sunday), sunday, null).find(rule => rule.id === "feed-nav").text, /could not be read just now/);
});

test("the feed tile is truthful on a weeknight: the US session is closed, the feeds are live, and nothing is called frozen", () => {
  const text = (value) => value.replaceAll("\u00a0", " ");
  // Tuesday 1 Dec 2026, 02:30 UTC: Monday 21:30 in New York. The session closed at 20:00; the feeds update all night.
  const night = Date.parse("2026-12-01T02:30:00.000Z");
  assert.equal(marketSession(night).open, false);
  assert.equal(feedsLiveNow(night), true);
  assert.equal(feedsHeadline(marketSession(night), "2026-12-01T02:10:00.000Z", night), "US session closed; feeds live (24/5)");
  assert.equal(text(feedsDetail(marketSession(night), "2026-12-01T02:10:00.000Z", night)), " Last update 20 min ago: the feeds keep updating overnight, and Basegate records a NAV only in the US session.");
  assert.match(primitivesNow(marketSession(night), night, "2026-12-01T01:00:00.000Z").find((item) => item.id === "session-guard").text, /a guard in feed-hours mode stays open tonight, while the feeds update/);
  assert.doesNotMatch(primitivesNow(marketSession(night), night, "2026-12-01T01:00:00.000Z").map((item) => item.text).join(" "), /frozen/);
  // Saturday: the feeds' own hours are closed, and frozen is the word.
  const saturday = Date.parse("2026-11-28T15:00:00.000Z");
  assert.equal(feedsLiveNow(saturday), false);
  assert.equal(text(feedsHeadline(marketSession(saturday), "2026-11-27T19:27:40.000Z", saturday)), "Frozen for 19 h 32 min");
  // The feeds resume on Sunday 20:00 New York (Mon 30 Nov 01:00 UTC), eight hours before the US session opens.
  assert.equal(feedsDetail(marketSession(saturday), "2026-11-27T19:27:40.000Z", saturday), " They hold those values until the feeds resume, 2026-11-30T01:00:00.000Z.");
  // After an early close (Fri 27 Nov 2026, 17:00 New York) the feeds stop too.
  const earlyClose = Date.parse("2026-11-27T23:00:00.000Z");
  assert.equal(feedsLiveNow(earlyClose), false);
  assert.match(feedsHeadline(marketSession(earlyClose), "2026-11-27T19:27:40.000Z", earlyClose), /^Frozen for/);
  // The notice on every screen says the same of the feeds.
  assert.equal(closedFeedsSentence(night), "Basegate records a NAV only in the US session; the Coinbase NAV feeds still update tonight.");
  assert.equal(closedFeedsSentence(saturday), "The Coinbase NAV feeds are frozen until 2026-11-30T01:00:00.000Z, and no NAV is recorded until the session reopens.");
  // In session the tile says how old the newest update is, and adds nothing.
  const open = Date.parse("2026-11-30T15:30:00.000Z");
  assert.equal(feedsDetail(marketSession(open), "2026-11-30T15:18:00.000Z", open), "");
});

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { CALENDAR_YEARS, closedSessionText, marketSession, NYSE_EARLY_CLOSES, NYSE_HOLIDAYS, SESSION_MODES, newYorkInstant, sessionCloseMinute } from "../lib/stocks/market-session.ts";

const open = (iso) => marketSession(iso).open;

test("the session runs 04:00 to 20:00 New York time on weekdays, in EST", () => {
  // Monday 30 Nov 2026, EST (UTC−5): 04:00 is 09:00Z and 20:00 is 01:00Z the next day.
  assert.equal(open("2026-11-30T08:59:59.000Z"), false, "03:59:59");
  assert.equal(marketSession("2026-11-30T08:59:00.000Z").reason, "before_open");
  assert.equal(open("2026-11-30T09:00:00.000Z"), true, "04:00");
  assert.equal(open("2026-12-01T00:59:59.000Z"), true, "19:59:59");
  assert.equal(open("2026-12-01T01:00:00.000Z"), false, "20:00");
  assert.equal(marketSession("2026-12-01T01:00:00.000Z").reason, "after_close");
  assert.equal(marketSession("2026-11-30T12:00:00.000Z").closesAt, "2026-12-01T01:00:00.000Z");
});

test("the same wall-clock edges hold in EDT, and across both daylight-saving changes", () => {
  // Thursday 24 Sep 2026, EDT (UTC−4): 04:00 is 08:00Z.
  assert.equal(open("2026-09-24T07:59:00.000Z"), false);
  assert.equal(open("2026-09-24T08:00:00.000Z"), true);
  assert.equal(open("2026-09-24T23:59:00.000Z"), true);
  assert.equal(open("2026-09-25T00:00:00.000Z"), false);
  // Clocks went forward on Sunday 8 March 2026: Friday 6 March closes at 01:00Z (EST), Monday 9 March opens at 08:00Z (EDT).
  assert.equal(open("2026-03-07T00:59:00.000Z"), true);
  assert.equal(open("2026-03-07T01:00:00.000Z"), false);
  assert.equal(marketSession("2026-03-07T01:00:00.000Z").nextOpenAt, "2026-03-09T08:00:00.000Z");
  assert.equal(open("2026-03-09T07:59:00.000Z"), false);
  assert.equal(open("2026-03-09T08:00:00.000Z"), true);
  // Clocks went back on Sunday 1 November 2026: Monday 2 November opens at 09:00Z (EST).
  assert.equal(marketSession("2026-10-31T12:00:00.000Z").nextOpenAt, "2026-11-02T09:00:00.000Z");
  assert.equal(open("2026-11-02T08:30:00.000Z"), false);
  assert.equal(open("2026-11-02T09:00:00.000Z"), true);
  assert.equal(newYorkInstant("2026-07-01", 4 * 60).toISOString(), "2026-07-01T08:00:00.000Z");
});

test("weekends are closed and reopen on Monday at 04:00", () => {
  // Saturday 28 Nov 2026, 01:30 New York.
  const saturday = marketSession("2026-11-28T06:30:00.000Z");
  assert.equal(saturday.open, false);
  assert.equal(saturday.reason, "weekend");
  assert.equal(saturday.nextOpenAt, "2026-11-30T09:00:00.000Z");
  assert.equal(marketSession("2026-11-29T20:00:00.000Z").reason, "weekend");
  assert.match(closedSessionText(saturday), /closed: it is the weekend\. It reopens 2026-11-30T09:00:00\.000Z\./);
});

test("NYSE holidays are closed all day, and the next open skips them", () => {
  const thanksgiving = marketSession("2026-11-26T15:00:00.000Z");
  assert.equal(thanksgiving.open, false);
  assert.equal(thanksgiving.reason, "holiday");
  assert.equal(thanksgiving.holiday, "Thanksgiving Day");
  assert.equal(thanksgiving.nextOpenAt, "2026-11-27T09:00:00.000Z");
  // The evening before Christmas Day (a Friday) reopens on Monday 28 December.
  assert.equal(open("2026-12-24T20:00:00.000Z"), true, "24 Dec is an early close at NYSE: still open at 15:00");
  assert.equal(marketSession("2026-12-25T15:00:00.000Z").holiday, "Christmas Day");
  assert.equal(marketSession("2026-12-25T02:00:00.000Z").nextOpenAt, "2026-12-28T09:00:00.000Z");
  assert.match(closedSessionText(thanksgiving), /NYSE holiday \(Thanksgiving Day\)/);
});

test("the holiday table is NYSE's 2026, 2027 and 2028 list as recorded", () => {
  const recorded = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/nyse-holidays.json", import.meta.url), "utf8"));
  const months = { January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, September: 9, November: 11, December: 12 };
  const dates = Object.entries(recorded.holidays).flatMap(([year, days]) => Object.values(days).map((text) => {
    const [, weekday, month, day] = text.match(/^(\w+), (\w+) (\d+)/);
    const date = `${year}-${String(months[month]).padStart(2, "0")}-${day.padStart(2, "0")}`;
    // The weekday NYSE prints is the date's own.
    assert.equal(new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }), weekday, date);
    return date;
  }));
  assert.deepEqual(dates.sort(), Object.keys(NYSE_HOLIDAYS).sort());
  assert.deepEqual(Object.keys(recorded.holidays).map(Number), [...CALENDAR_YEARS]);
  assert.equal(Object.keys(NYSE_HOLIDAYS).length, 29, "ten in 2026, ten in 2027, nine in 2028");
  // 1 January 2028 is a Saturday: NYSE observes no New Year's Day, and Friday 31 December 2027 trades.
  assert.equal(NYSE_HOLIDAYS["2028-01-01"], undefined);
  assert.equal(NYSE_HOLIDAYS["2027-12-31"], undefined);
  assert.equal(open("2027-12-31T15:00:00.000Z"), true);
  assert.equal(marketSession("2028-01-01T15:00:00.000Z").reason, "weekend");
  assert.equal(open("2028-01-03T15:00:00.000Z"), true, "Monday 3 January 2028 is the year's first session");
  // The early closes are the dates of the recorded footnotes, each named in its footnote's text.
  assert.deepEqual(Object.keys(recorded.earlyCloses).sort(), Object.keys(NYSE_EARLY_CLOSES).sort());
  const footnotes = Object.values(recorded.footnotes).join(" ");
  for (const date of Object.keys(NYSE_EARLY_CLOSES)) {
    const [year, month, day] = date.split("-").map(Number);
    const monthName = Object.keys(months).find(name => months[name] === month);
    assert.match(footnotes, new RegExp(`${monthName} ${day}, ${year}`), date);
    assert.equal(NYSE_HOLIDAYS[date], undefined, `${date} is a trading day`);
  }
});

test("an NYSE early-close day ends at 17:00 New York time, in EST and EDT", () => {
  // Friday 27 Nov 2026 (EST): 17:00 is 22:00Z. The feeds' last update that day was 14:27 New York.
  assert.equal(sessionCloseMinute("2026-11-27"), 17 * 60);
  assert.equal(sessionCloseMinute("2026-11-30"), 20 * 60);
  assert.equal(open("2026-11-27T09:00:00.000Z"), true, "04:00");
  assert.equal(marketSession("2026-11-27T15:00:00.000Z").closesAt, "2026-11-27T22:00:00.000Z");
  assert.equal(open("2026-11-27T21:59:59.000Z"), true, "16:59:59");
  const closed = marketSession("2026-11-27T22:00:00.000Z");
  assert.deepEqual(closed, { open: false, reason: "early_close", holiday: null, nextOpenAt: "2026-11-30T09:00:00.000Z", closesAt: null });
  assert.equal(marketSession("2026-11-28T04:59:00.000Z").reason, "early_close", "to midnight New York");
  assert.equal(marketSession("2026-11-28T05:00:00.000Z").reason, "weekend");
  assert.match(closedSessionText(closed), /closed: it closed early at 17:00 New York time \(an NYSE early close\)\. It reopens 2026-11-30T09:00:00\.000Z\./);
  // Thursday 24 Dec 2026, then Christmas Day and the weekend: 83 hours to Monday's open.
  assert.equal(marketSession("2026-12-24T22:00:00.000Z").nextOpenAt, "2026-12-28T09:00:00.000Z");
  // Monday 3 July 2028 (EDT): 17:00 is 21:00Z; Tuesday 4 July is the holiday.
  assert.equal(open("2028-07-03T20:59:59.000Z"), true);
  assert.deepEqual(marketSession("2028-07-03T21:00:00.000Z"), { open: false, reason: "early_close", holiday: null, nextOpenAt: "2028-07-05T08:00:00.000Z", closesAt: null });
  // The other two.
  assert.equal(marketSession("2027-11-26T23:00:00.000Z").reason, "early_close");
  assert.equal(marketSession("2028-11-24T23:00:00.000Z").reason, "early_close");
  // 2 July 2027 and 24 December 2027 (the observed holiday) are not early closes.
  assert.equal(open("2027-07-02T22:00:00.000Z"), true);
  assert.equal(marketSession("2027-12-24T15:00:00.000Z").reason, "holiday");
});

test("the early close rests on the feeds' recorded rounds of Friday 27 Nov 2026", () => {
  const recorded = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/feed-rounds-history.json", import.meta.url), "utf8"));
  const updates = (date) => recorded.feeds.flatMap(feed => feed.rounds.filter(round => round.newYorkDate === date).map(round => round.newYorkTime)).sort();
  const between = (date, from, to) => updates(date).filter(time => time >= from && time < to).length;
  assert.equal(recorded.feeds.length, 7);
  // The feeds kept updating after NYSE's 13:00 core close, and the last update was 14:27.
  assert.equal(between("2026-11-27", "13:00", "17:00"), 5);
  assert.equal(updates("2026-11-27").at(-1), "14:27");
  assert.equal(between("2026-11-27", "17:00", "24:00"), 0);
  // The Friday and the Wednesday before, ordinary days ahead of a closure, updated from 17:00 to 20:00 and never after.
  assert.equal(between("2026-11-20", "17:00", "20:00"), 11);
  assert.equal(between("2026-11-25", "17:00", "20:00"), 10);
  assert.equal(between("2026-11-20", "20:00", "24:00"), 0);
  assert.equal(between("2026-11-25", "20:00", "24:00"), 0);
  // No update while the app's calendar says a weekend or a full-day holiday before 20:00 New York.
  assert.equal(updates("2026-11-21").length, 0);
  assert.equal(updates("2026-11-22").filter(time => time < "20:00").length, 0);
  assert.equal(updates("2026-11-26").filter(time => time < "20:00").length, 0);
  // Every recorded update that falls in the app's session is on a day the calendar calls a trading day.
  for (const feed of recorded.feeds) for (const round of feed.rounds) {
    const session = marketSession(round.updatedAt);
    if (session.open) assert.equal(NYSE_HOLIDAYS[round.newYorkDate], undefined);
  }
});

test("a date past the calendar fails closed", () => {
  const later = marketSession("2029-01-02T15:00:00.000Z");
  assert.equal(later.open, false);
  assert.equal(later.reason, "calendar");
  assert.equal(later.nextOpenAt, null);
  assert.equal(marketSession("2025-12-31T15:00:00.000Z").reason, "calendar");
  // The last session of the calendar: Friday 29 December 2028; nothing is known after it.
  assert.equal(marketSession("2028-12-29T03:00:00.000Z").nextOpenAt, "2028-12-29T09:00:00.000Z");
  assert.equal(marketSession("2028-12-29T08:00:00.000Z").reason, "before_open");
  assert.equal(open("2028-12-29T15:00:00.000Z"), true);
  assert.deepEqual(marketSession("2028-12-30T02:00:00.000Z"), { open: false, reason: "after_close", holiday: null, nextOpenAt: null, closesAt: null });
  // The year boundary inside the calendar: Friday 31 December 2027 reopens Monday 3 January 2028.
  assert.equal(marketSession("2028-01-01T02:00:00.000Z").nextOpenAt, "2028-01-03T09:00:00.000Z");
});

test("feed hours: Sunday 20:00 to Friday 20:00 New York without a break, a holiday from the evening before to its own evening", () => {
  const feed = (iso) => marketSession(iso, "feed_hours");
  // The week of 16 Nov 2026 (EST): open from Sunday 15 Nov 20:00 (01:00Z Monday) to Friday 20 Nov 20:00.
  assert.deepEqual(feed("2026-11-16T00:59:59.000Z"), { open: false, reason: "weekend", holiday: null, nextOpenAt: "2026-11-16T01:00:00.000Z", closesAt: null });
  assert.deepEqual(feed("2026-11-16T01:00:00.000Z"), { open: true, reason: null, holiday: null, nextOpenAt: "2026-11-16T01:00:00.000Z", closesAt: "2026-11-21T01:00:00.000Z" });
  assert.equal(feed("2026-11-17T07:00:00.000Z").open, true, "Tuesday 02:00 New York");
  assert.equal(open("2026-11-17T07:00:00.000Z"), false, "the US session is closed then");
  assert.deepEqual(feed("2026-11-19T03:00:00.000Z"), { open: true, reason: null, holiday: null, nextOpenAt: "2026-11-19T01:00:00.000Z", closesAt: "2026-11-21T01:00:00.000Z" });
  assert.deepEqual(feed("2026-11-21T01:00:00.000Z"), { open: false, reason: "after_close", holiday: null, nextOpenAt: "2026-11-23T01:00:00.000Z", closesAt: null });
  assert.equal(feed("2026-11-21T15:00:00.000Z").reason, "weekend");
  // Thanksgiving week: closed Wednesday 20:00 to Thursday 20:00, then Friday's session to its 17:00 early close.
  assert.equal(feed("2026-11-25T15:00:00.000Z").closesAt, "2026-11-26T01:00:00.000Z");
  assert.deepEqual(feed("2026-11-26T15:00:00.000Z"), { open: false, reason: "holiday", holiday: "Thanksgiving Day", nextOpenAt: "2026-11-27T01:00:00.000Z", closesAt: null });
  assert.deepEqual(feed("2026-11-27T01:00:00.000Z"), { open: true, reason: null, holiday: null, nextOpenAt: "2026-11-27T01:00:00.000Z", closesAt: "2026-11-27T22:00:00.000Z" });
  assert.deepEqual(feed("2026-11-27T22:00:00.000Z"), { open: false, reason: "early_close", holiday: null, nextOpenAt: "2026-11-30T01:00:00.000Z", closesAt: null });
  // In EDT: Sunday 20:00 is 00:00Z Monday.
  assert.equal(feed("2026-07-12T23:59:59.000Z").open, false);
  assert.equal(feed("2026-07-13T00:00:00.000Z").open, true);
  // The calendar's ends fail closed in this mode too.
  assert.deepEqual(feed("2029-01-01T01:00:00.000Z"), { open: false, reason: "weekend", holiday: null, nextOpenAt: null, closesAt: null });
  assert.equal(feed("2029-01-02T15:00:00.000Z").reason, "calendar");
  // The default is the US trading hours, unchanged.
  assert.deepEqual(marketSession("2026-11-17T07:00:00.000Z"), marketSession("2026-11-17T07:00:00.000Z", "extended"));
  assert.deepEqual([...SESSION_MODES], ["extended", "feed_hours"]);
});

test("every recorded round of the seven NAV feeds falls inside feed hours; the US session misses the overnight ones", () => {
  const recorded = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/feed-rounds-history.json", import.meta.url), "utf8"));
  const rounds = recorded.feeds.flatMap(feed => feed.rounds.map(round => ({ symbol: feed.symbol, ...round })));
  assert.equal(rounds.length, 1941);
  // No exception and no tolerance at the edges.
  const outside = rounds.filter(round => !marketSession(round.updatedAt, "feed_hours").open).map(round => `${round.symbol} ${round.updatedAt}`);
  assert.deepEqual(outside, []);
  // How close the rounds come to the model's edges: the first after an open is 20 seconds in (Sunday
  // and Thanksgiving evenings at 20:00:20 New York), the last before a close 36 minutes before it.
  const afterOpen = Math.min(...rounds.map(round => Date.parse(round.updatedAt) - Date.parse(marketSession(round.updatedAt, "feed_hours").nextOpenAt)));
  const beforeClose = Math.min(...rounds.map(round => Date.parse(marketSession(round.updatedAt, "feed_hours").closesAt) - Date.parse(round.updatedAt)));
  assert.equal(afterOpen, 20_000);
  assert.equal(beforeClose, 2_163_000);
  // Each closure the model has in those two weeks is empty of rounds, and each reopening is used at once.
  const between = (from, to) => rounds.filter(round => round.updatedAt >= from && round.updatedAt < to).length;
  assert.equal(between("2026-11-21T01:00:00.000Z", "2026-11-23T01:00:00.000Z"), 0, "Friday 20 Nov 20:00 to Sunday 22 Nov 20:00");
  assert.equal(between("2026-11-26T01:00:00.000Z", "2026-11-27T01:00:00.000Z"), 0, "Wednesday 20:00 to Thanksgiving 20:00");
  assert.equal(between("2026-11-27T22:00:00.000Z", "2026-11-30T01:00:00.000Z"), 0, "after Friday's 17:00 early close");
  assert.equal(between("2026-11-23T01:00:00.000Z", "2026-11-23T01:01:00.000Z"), 7, "all seven within a minute of Sunday 20:00");
  assert.equal(between("2026-11-27T01:00:00.000Z", "2026-11-27T01:01:00.000Z"), 7, "all seven within a minute of 20:00 on Thanksgiving");
  // The US trading hours are a subset: 254 of the rounds were written between 20:00 and 04:00 New York.
  const overnight = rounds.filter(round => !marketSession(round.updatedAt).open);
  assert.equal(overnight.length, 254);
  for (const round of overnight) assert.ok(round.newYorkTime >= "20:00" || round.newYorkTime < "04:00", `${round.symbol} ${round.updatedAt}`);
});

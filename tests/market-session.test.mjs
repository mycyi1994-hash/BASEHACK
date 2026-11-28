import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { closedSessionText, marketSession, NYSE_HOLIDAYS, newYorkInstant } from "../lib/xstocks/market-session.ts";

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
  assert.equal(open("2026-12-24T20:00:00.000Z"), true, "24 Dec is an early close at NYSE but a session day here");
  assert.equal(marketSession("2026-12-25T15:00:00.000Z").holiday, "Christmas Day");
  assert.equal(marketSession("2026-12-25T02:00:00.000Z").nextOpenAt, "2026-12-28T09:00:00.000Z");
  assert.match(closedSessionText(thanksgiving), /NYSE holiday \(Thanksgiving Day\)/);
});

test("the holiday table is NYSE's 2026 and 2027 list as recorded", () => {
  const recorded = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/nyse-holidays.json", import.meta.url), "utf8"));
  const months = { January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, September: 9, November: 11, December: 12 };
  const dates = Object.entries(recorded.holidays).flatMap(([year, days]) => Object.values(days).map((text) => {
    const [, month, day] = text.match(/^\w+, (\w+) (\d+)/);
    return `${year}-${String(months[month]).padStart(2, "0")}-${day.padStart(2, "0")}`;
  }));
  assert.deepEqual(dates.sort(), Object.keys(NYSE_HOLIDAYS).sort());
});

test("a date past the calendar fails closed", () => {
  const later = marketSession("2028-01-04T15:00:00.000Z");
  assert.equal(later.open, false);
  assert.equal(later.reason, "calendar");
  assert.equal(later.nextOpenAt, null);
  assert.equal(marketSession("2027-12-31T03:00:00.000Z").nextOpenAt, "2027-12-31T09:00:00.000Z");
  assert.equal(marketSession("2027-12-31T08:00:00.000Z").reason, "before_open");
});

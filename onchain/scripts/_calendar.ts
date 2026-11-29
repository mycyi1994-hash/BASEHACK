/**
 * Moments of the US equity session chosen relative to "now" (a chain's latest block time), for the
 * tests and the rehearsal that travel in time. Hardhat starts its chain at the wall clock and time
 * travel only goes forward, so a fixed date stops working once it has passed. These helpers pick the
 * next suitable week or holiday after a given time from the same calendar the app and
 * GrabitSessionGuard carry (lib/stocks/market-session.ts: New York 2026–2028), and fail with a
 * plain message once the calendar has none left.
 */
import { CALENDAR_YEARS, NYSE_EARLY_CLOSES, NYSE_HOLIDAYS, marketSession, newYorkInstant, newYorkTime } from "../../lib/stocks/market-session";

const DAY = 86_400;

export class CalendarExpiredError extends Error {
  constructor(what: string, after: number) {
    super(
      `No ${what} is left in the market calendar after ${new Date(after * 1000).toISOString()}: lib/stocks/market-session.ts and ` +
        `GrabitSessionGuard cover New York ${CALENDAR_YEARS[0]}–${CALENDAR_YEARS.at(-1)} only. Extend both calendars (a new guard deployment) to keep the time-travel tests and the rehearsal running.`,
    );
    this.name = "CalendarExpiredError";
  }
}

/** A New York calendar date `days` after `date`. */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Sunday 0 … Saturday 6. */
export const weekdayOf = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay();

const inCalendar = (date: string) => CALENDAR_YEARS.includes(Number(date.slice(0, 4)));

/** Whether `date` is an NYSE trading day the calendar knows. */
export const isTradingDay = (date: string): boolean => inCalendar(date) && weekdayOf(date) >= 1 && weekdayOf(date) <= 5 && !NYSE_HOLIDAYS[date];

/** A trading day with the whole 04:00–20:00 session: not one of NYSE's early closes (17:00). */
export const isFullTradingDay = (date: string): boolean => isTradingDay(date) && !NYSE_EARLY_CLOSES[date];

/** Unix seconds of a New York wall-clock time, "HH:MM". */
export function nyAt(date: string, clock: string): number {
  const [hours, minutes] = clock.split(":").map(Number);
  return newYorkInstant(date, hours * 60 + minutes).getTime() / 1000;
}

/** The ISO instant of a New York wall-clock time. */
export const nyIso = (date: string, clock: string): string => new Date(nyAt(date, clock) * 1000).toISOString();

/** The New York date of a unix time. */
export const nyDate = (unix: number): string => newYorkTime(new Date(unix * 1000)).date;

/** New York's UTC offset in hours at noon of `date` (4 or 5). */
const offsetOf = (date: string) => (Date.parse(`${date}T12:00:00Z`) / 1000 - nyAt(date, "12:00") === -4 * 3600 ? 4 : 5);

export interface TradingWeeks {
  /** The Monday the first week starts on (New York date). */
  monday: string;
  /** The New York date `days` after that Monday. */
  date(days: number): string;
  /** Unix seconds of "HH:MM" New York, `days` after that Monday. */
  at(days: number, clock: string): number;
  /** The same, as an ISO string. */
  iso(days: number, clock: string): string;
}

/**
 * The first run of `weeks` whole trading weeks that starts after `after` (unix seconds, with the
 * Sunday before the first Monday still ahead): every weekday from the first Monday to the Monday
 * after the last week is a full trading day (no early close), and New York's UTC offset does not change from that Sunday
 * to that last Monday, so a fixed number of seconds is the same wall-clock span.
 */
export function nextTradingWeeks(after: number, weeks = 1): TradingWeeks {
  let monday = nyDate(after);
  while (weekdayOf(monday) !== 1 || nyAt(addDays(monday, -1), "00:00") <= after) monday = addDays(monday, 1);
  for (; inCalendar(monday); monday = addDays(monday, 7)) {
    const span = 7 * weeks;
    let ok = isFullTradingDay(addDays(monday, span)) && offsetOf(addDays(monday, -1)) === offsetOf(addDays(monday, span));
    for (let day = 0; ok && day < span; day += 1) {
      const date = addDays(monday, day);
      if (weekdayOf(date) >= 1 && weekdayOf(date) <= 5 && !isFullTradingDay(date)) ok = false;
    }
    if (ok) {
      const start = monday;
      return {
        monday: start,
        date: days => addDays(start, days),
        at: (days, clock) => nyAt(addDays(start, days), clock),
        iso: (days, clock) => nyIso(addDays(start, days), clock),
      };
    }
  }
  throw new CalendarExpiredError(weeks === 1 ? "whole trading week" : `run of ${weeks} whole trading weeks`, after);
}

export interface WeekdayHoliday {
  /** The holiday's New York date, a Monday to Friday NYSE full-day holiday. */
  date: string;
  name: string;
  /** The trading day before it, a full one (no early close). */
  eve: string;
  /** When the session opens after it (ISO). */
  nextOpenAt: string;
}

/**
 * The first NYSE weekday holiday whose eve (the day before) is a full trading day (open to 20:00,
 * so not Christmas after an early-close Christmas Eve) and starts after `after`; with `friday`, only
 * a Friday holiday (a long closed stretch: holiday and weekend).
 */
export function nextWeekdayHoliday(after: number, options: { friday?: boolean } = {}): WeekdayHoliday {
  const dates = Object.keys(NYSE_HOLIDAYS).sort();
  for (const date of dates) {
    const eve = addDays(date, -1);
    if (nyAt(eve, "00:00") <= after || !isFullTradingDay(eve)) continue;
    if (options.friday && weekdayOf(date) !== 5) continue;
    const nextOpenAt = marketSession(nyAt(date, "10:00") * 1000).nextOpenAt;
    if (!nextOpenAt) continue;
    return { date, name: NYSE_HOLIDAYS[date], eve, nextOpenAt };
  }
  throw new CalendarExpiredError(options.friday ? "Friday NYSE holiday" : "weekday NYSE holiday", after);
}

export interface EarlyClose {
  /** The early close's New York date: the session ends at 17:00. */
  date: string;
  name: string;
  /** When the session opens after it (ISO). */
  nextOpenAt: string;
}

/** The first NYSE early-close day that starts after `after`. */
export function nextEarlyClose(after: number): EarlyClose {
  for (const date of Object.keys(NYSE_EARLY_CLOSES).sort()) {
    if (nyAt(date, "00:00") <= after) continue;
    const nextOpenAt = marketSession(nyAt(date, "18:00") * 1000).nextOpenAt;
    if (!nextOpenAt) continue;
    return { date, name: NYSE_EARLY_CLOSES[date], nextOpenAt };
  }
  throw new CalendarExpiredError("NYSE early close", after);
}

export { DAY };

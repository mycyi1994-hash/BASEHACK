/**
 * The US equity session MAG7 records in: Monday to Friday, 04:00 to 20:00 America/New_York
 * (pre-market through after-hours), except NYSE full-day holidays, and only to 17:00 on NYSE's
 * early-close days. Outside it the Coinbase NAV feeds freeze and Base's docs say never to settle
 * against a frozen feed, so the publisher records nothing, the last record passes the fund's one-hour
 * limit, and cash orders at the fund close until the session reopens.
 *
 * New York time comes from Intl (IANA zone data), so daylight saving needs no table here. The
 * holidays and early closes are NYSE's own list for 2026, 2027 and 2028
 * (https://www.nyse.com/markets/hours-calendars, read 29 Nov 2026 and recorded in
 * fixtures/base-tokenized-stocks/nyse-holidays.json). A date in a year this table does not cover
 * counts as closed: the calendar fails closed until someone adds that year.
 *
 * Early closes. NYSE closes at 13:00 and its late trading sessions at 17:00 on the day after
 * Thanksgiving, on Christmas Eve and on 3 July in some years. The feeds' rounds on Base for Friday
 * 27 Nov 2026 (fixtures/base-tokenized-stocks/feed-rounds-history.json) show updates after 13:00, the
 * last at 14:27 New York, and none later that day, against 11 and 10 updates between 17:00 and 20:00
 * on the ordinary Friday and Wednesday before. The session therefore ends at 17:00 on those days,
 * the latest time an NYSE venue trades. GrabitSessionGuard carries the same tables on chain.
 */
export const SESSION_TIME_ZONE = "America/New_York";
export const SESSION_OPEN_MINUTE = 4 * 60;
export const SESSION_CLOSE_MINUTE = 20 * 60;
/** The closing minute on an NYSE early-close day: 17:00, when the late trading sessions end. */
export const SESSION_EARLY_CLOSE_MINUTE = 17 * 60;

/** NYSE full-day holidays by New York date. */
export const NYSE_HOLIDAYS: Readonly<Record<string, string>> = {
  "2026-01-01": "New Year’s Day",
  "2026-01-19": "Martin Luther King, Jr. Day",
  "2026-02-16": "Washington’s Birthday",
  "2026-04-03": "Good Friday",
  "2026-05-25": "Memorial Day",
  "2026-06-19": "Juneteenth",
  "2026-07-03": "Independence Day (observed)",
  "2026-09-07": "Labor Day",
  "2026-11-26": "Thanksgiving Day",
  "2026-12-25": "Christmas Day",
  "2027-01-01": "New Year’s Day",
  "2027-01-18": "Martin Luther King, Jr. Day",
  "2027-02-15": "Washington’s Birthday",
  "2027-03-26": "Good Friday",
  "2027-05-31": "Memorial Day",
  "2027-06-18": "Juneteenth (observed)",
  "2027-07-05": "Independence Day (observed)",
  "2027-09-06": "Labor Day",
  "2027-11-25": "Thanksgiving Day",
  "2027-12-24": "Christmas Day (observed)",
  // 2028 has no New Year’s Day holiday: 1 January is a Saturday and NYSE observes none.
  "2028-01-17": "Martin Luther King, Jr. Day",
  "2028-02-21": "Washington’s Birthday",
  "2028-04-14": "Good Friday",
  "2028-05-29": "Memorial Day",
  "2028-06-19": "Juneteenth",
  "2028-07-04": "Independence Day",
  "2028-09-04": "Labor Day",
  "2028-11-23": "Thanksgiving Day",
  "2028-12-25": "Christmas Day",
};
/** NYSE early closes by New York date: the session ends at 17:00 instead of 20:00. */
export const NYSE_EARLY_CLOSES: Readonly<Record<string, string>> = {
  "2026-11-27": "the day after Thanksgiving",
  "2026-12-24": "Christmas Eve",
  "2027-11-26": "the day after Thanksgiving",
  "2028-07-03": "the day before Independence Day",
  "2028-11-24": "the day after Thanksgiving",
};
/** Years whose holidays and early closes are all in the tables above. */
export const CALENDAR_YEARS: readonly number[] = [2026, 2027, 2028];

/** The minute the session closes on a New York date: 17:00 on an early-close day, else 20:00. */
export const sessionCloseMinute = (date: string): number => NYSE_EARLY_CLOSES[date] ? SESSION_EARLY_CLOSE_MINUTE : SESSION_CLOSE_MINUTE;

export type ClosedReason = "weekend" | "holiday" | "before_open" | "after_close" | "calendar" | "early_close";
export type MarketSession = {
  open: boolean;
  reason: ClosedReason | null;
  /** The holiday's name when reason is "holiday". */
  holiday: string | null;
  /** When the session next opens (or opened, while it is open); null past the calendar. */
  nextOpenAt: string | null;
  /** When the current session closes; null while closed. */
  closesAt: string | null;
};

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
let formatter: Intl.DateTimeFormat | null = null;

/** The New York calendar date, weekday and minute of the day for an instant. */
export function newYorkTime(at: Date): { date: string; year: number; weekday: number; minute: number } {
  formatter ??= new Intl.DateTimeFormat("en-US", { timeZone: SESSION_TIME_ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit" });
  const parts = Object.fromEntries(formatter.formatToParts(at).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, year: Number(parts.year), weekday: WEEKDAYS[parts.weekday], minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** The instant of a New York wall-clock time; New York is UTC−4 or UTC−5, and only one matches. */
export function newYorkInstant(date: string, minute: number): Date {
  const [year, month, day] = date.split("-").map(Number);
  for (const offsetHours of [4, 5]) {
    const candidate = new Date(Date.UTC(year, month - 1, day, Math.floor(minute / 60) + offsetHours, minute % 60));
    const local = newYorkTime(candidate);
    if (local.date === date && local.minute === minute) return candidate;
  }
  throw new Error(`No New York time ${date} ${minute}`);
}

const tradingDay = (date: string, weekday: number) => weekday >= 1 && weekday <= 5 && !NYSE_HOLIDAYS[date];

/** A calendar date `days` after `date`, and its weekday; plain date arithmetic, no time zone. */
function shiftDate(date: string, days: number): { date: string; year: number; weekday: number } {
  const [year, month, day] = date.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return { date: shifted.toISOString().slice(0, 10), year: shifted.getUTCFullYear(), weekday: shifted.getUTCDay() };
}

/** The next session open after a closed moment, or null past the calendar. */
function nextOpen(local: { date: string; minute: number }): string | null {
  for (let days = 0; days < 14; days += 1) {
    const candidate = shiftDate(local.date, days);
    if (!CALENDAR_YEARS.includes(candidate.year)) return null;
    if (!tradingDay(candidate.date, candidate.weekday)) continue;
    // Today's open counts only while it is still ahead.
    if (days === 0 && local.minute >= SESSION_OPEN_MINUTE) continue;
    return newYorkInstant(candidate.date, SESSION_OPEN_MINUTE).toISOString();
  }
  return null;
}

/** Whether the US equity session is open at `at`, and if not, why and when it reopens. */
export function marketSession(at: Date | string | number): MarketSession {
  const now = new Date(at);
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid time");
  const local = newYorkTime(now);
  if (!CALENDAR_YEARS.includes(local.year)) return { open: false, reason: "calendar", holiday: null, nextOpenAt: null, closesAt: null };
  const holiday = NYSE_HOLIDAYS[local.date] ?? null;
  const weekend = local.weekday === 0 || local.weekday === 6;
  const close = sessionCloseMinute(local.date);
  if (!weekend && !holiday && local.minute >= SESSION_OPEN_MINUTE && local.minute < close) {
    return { open: true, reason: null, holiday: null, nextOpenAt: newYorkInstant(local.date, SESSION_OPEN_MINUTE).toISOString(), closesAt: newYorkInstant(local.date, close).toISOString() };
  }
  const reason: ClosedReason = weekend ? "weekend" : holiday ? "holiday" : local.minute < SESSION_OPEN_MINUTE ? "before_open" : close === SESSION_EARLY_CLOSE_MINUTE ? "early_close" : "after_close";
  return { open: false, reason, holiday, nextOpenAt: nextOpen(local), closesAt: null };
}

/** One plain sentence for a closed session, naming when it reopens. */
export function closedSessionText(session: MarketSession, formatTime: (iso: string) => string = iso => iso): string {
  const why = session.reason === "weekend" ? "it is the weekend"
    : session.reason === "holiday" ? `it is an NYSE holiday (${session.holiday})`
    : session.reason === "before_open" ? "it opens at 04:00 New York time"
    : session.reason === "after_close" ? "it closed at 20:00 New York time"
    : session.reason === "early_close" ? "it closed early at 17:00 New York time (an NYSE early close)"
    : "this date is past the market calendar Grabit carries";
  return `The US stock market session is closed: ${why}. ${session.nextOpenAt ? `It reopens ${formatTime(session.nextOpenAt)}.` : "No reopening time is known."}`;
}

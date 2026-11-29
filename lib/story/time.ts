/**
 * Times for the story page's recorded moments, built by hand rather than with toLocaleString so the
 * server and every browser print the same text (a locale's punctuation differs between engines, and
 * the page is rendered on the server first).
 */
import { newYorkTime } from "../stocks/market-session";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (value: number) => String(value).padStart(2, "0");

/** "Sat 28 Nov, 05:32 UTC". */
export function utcStamp(iso: string): string {
  const at = new Date(iso);
  return `${DAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}, ${two(at.getUTCHours())}:${two(at.getUTCMinutes())} UTC`;
}

/** "05:32 UTC". */
export function utcClock(iso: string): string {
  const at = new Date(iso);
  return `${two(at.getUTCHours())}:${two(at.getUTCMinutes())} UTC`;
}

/** "Fri 27 Nov, 20:00 New York", from the session calendar's own New York clock. */
export function newYorkStamp(iso: string): string {
  const local = newYorkTime(new Date(iso));
  const [, month, day] = local.date.split("-").map(Number);
  return `${DAYS[local.weekday]} ${day} ${MONTHS[month - 1]}, ${two(Math.floor(local.minute / 60))}:${two(local.minute % 60)} New York`;
}

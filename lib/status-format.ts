/** How /status writes times and spans: plain text that reads the same on the server and in every browser. */

/** "29 Nov 2026, 16:44 UTC": the same text on the server and in every browser. */
export function utc(iso: string | null): string {
  if (!iso || !Number.isFinite(Date.parse(iso))) return "—";
  const date = new Date(iso);
  return `${date.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getUTCMonth()]} ${date.getUTCFullYear()}, ${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")} UTC`;
}
/** "42 seconds", "7 minutes", "3 hours 5 minutes", "2 days 4 hours". */
export function span(seconds: number | null): string {
  if (seconds === null) return "—";
  const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`;
  if (seconds < 90) return plural(seconds, "second");
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return plural(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${plural(hours, "hour")}${minutes % 60 ? ` ${plural(minutes % 60, "minute")}` : ""}`;
  return `${plural(Math.floor(hours / 24), "day")}${hours % 24 ? ` ${plural(hours % 24, "hour")}` : ""}`;
}

"use client";

import { useEffect, useState } from "react";
import { shortTime } from "@/lib/product-market";
import { closedSessionText, marketSession, type MarketSession } from "@/lib/xstocks/market-session";

// Whether the latest USTX NAV record is past the hour the fund and the lending market accept it,
// from the public NAV API (served from a recent read), shared by every component on the page and
// read again every two minutes. Until the first read, and whenever it fails, nothing is claimed.

type NavRecord = { effectiveAt: string; validUntil: string } | null;
let shared: { at: number; value: Promise<NavRecord> } | null = null;

function readRecord(): Promise<NavRecord> {
  if (shared && Date.now() - shared.at < 60_000) return shared.value;
  const value = fetch("/api/v1/ustx", { cache: "no-store" })
    .then(response => response.ok ? response.json() : null)
    .then(body => typeof body?.nav?.effectiveAt === "string" && typeof body.nav.validUntil === "string" ? { effectiveAt: body.nav.effectiveAt, validUntil: body.nav.validUntil } : null)
    .catch(() => null);
  shared = { at: Date.now(), value };
  return value;
}

export type NavDelay = { effectiveAt: string; validUntil: string; lateMs: number };

/** The latest record while it is past its hour, so orders and new loans wait for the next one; otherwise null. */
export function useNavDelay(): NavDelay | null {
  const [state, setState] = useState<{ record: NavRecord; now: number }>({ record: null, now: 0 });
  useEffect(() => {
    let alive = true;
    const load = () => void readRecord().then(record => { if (alive) setState({ record, now: Date.now() }); });
    load();
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 120_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);
  const { record, now } = state;
  if (!record || !now || now < Date.parse(record.validUntil)) return null;
  return { ...record, lateMs: now - Date.parse(record.effectiveAt) };
}

/** "4 h 40 min" or "35 min", with no-break spaces so a number keeps its unit on the same line. */
export function delayText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)}\u00a0h ${minutes % 60}\u00a0min` : `${minutes}\u00a0min`;
}

/**
 * The US equity session as this browser's clock sees it, checked each minute; null until mounted, so
 * the server render claims nothing. Outside it the NAV feeds freeze and no NAV is recorded.
 */
export function useMarketSession(): MarketSession | null {
  const [session, setSession] = useState<MarketSession | null>(null);
  useEffect(() => {
    const read = () => setSession(marketSession(Date.now()));
    read();
    const timer = window.setInterval(read, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return session;
}

/** What a closed session means for orders, with when it reopens; null while it is open. */
export function closedSessionNotice(session: MarketSession | null, delay: NavDelay | null): string | null {
  if (!session || session.open) return null;
  const orders = delay
    ? "Cash orders at the fund and new loans are closed until then"
    : "Cash orders at the fund and new loans close once the last NAV record is an hour old, and stay closed until then";
  return `${closedSessionText(session, shortTime)} The Coinbase NAV feeds do not update outside it, so no new NAV is recorded. ${orders}; the constant-product pool still trades, at a price that drifts from the NAV.`;
}

/** A notice on every screen while the US session is closed or the NAV record is past its hour. */
export function NavDelayNotice() {
  const delay = useNavDelay();
  const session = useMarketSession();
  const closed = closedSessionNotice(session, delay);
  if (closed) return <p className="gmd-delay-notice" role="status"><b>US market closed</b> {closed}</p>;
  if (!delay) return null;
  return <p className="gmd-delay-notice" role="status"><b>NAV record delayed</b> The latest is from {shortTime(delay.effectiveAt)}, {delayText(delay.lateMs)} ago. Orders at the fund, new loans and the two NAV-guarded pools wait for the next record; the constant-product pool still trades, at a price that drifts from the NAV.</p>;
}

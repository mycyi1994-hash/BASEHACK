"use client";

import { useEffect, useState } from "react";
import { shortTime } from "@/lib/product-market";
import { closedSessionText, marketSession, type MarketSession } from "@/lib/stocks/market-session";
import { closedFeedsSentence } from "@/lib/story/market-now";
import { guardAgrees, guardText, readSessionGuard, readSettlementGuard, type GuardStatus } from "@/lib/stocks/session-guard";
import { deployment } from "@/lib/deployment";
import { DEFAULT_SETTLEMENT_CHAIN } from "@/lib/chains";
import { mainnetDeployment } from "@/lib/deployment";
import { fetchWhenDeployed, navApiDeployed } from "./deployedFetch";

// Whether the latest MAG7 NAV record is past the hour the fund and the lending market accept it,
// from the public NAV API (served from a recent read), shared by every component on the page and
// read again every two minutes. Until the first read, and whenever it fails, nothing is claimed.

type NavRecord = { effectiveAt: string; validUntil: string } | null;
let shared: { at: number; value: Promise<NavRecord> } | null = null;

function readRecord(): Promise<NavRecord> {
  if (shared && Date.now() - shared.at < 60_000) return shared.value;
  const value = fetchWhenDeployed(navApiDeployed(), "/api/v1/mag7", { cache: "no-store" })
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
  const feeds = closedFeedsSentence(Date.now(), shortTime);
  return `${closedSessionText(session, shortTime)} ${feeds} ${orders}; the constant-product pool still trades, at a price that drifts from the NAV.`;
}

/**
 * What GrabitSessionGuard on Base says about the session, read every two minutes while `active`; null
 * while no guard is pinned (lib/deployment.ts), so nothing extra is shown. An unreadable guard gives
 * "unavailable", never a guessed state.
 */
export function useGuardSession(active: boolean): GuardStatus | "unavailable" | null {
  const pinned = mainnetDeployment().sessionGuard !== null;
  const [status, setStatus] = useState<GuardStatus | "unavailable" | null>(null);
  useEffect(() => {
    if (!pinned || !active) return;
    let alive = true;
    const load = () => void readSessionGuard().then(value => { if (alive) setStatus(value); }).catch(() => { if (alive) setStatus("unavailable"); });
    load();
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 120_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [pinned, active]);
  return pinned && active ? status : null;
}

/** The guard deployed on Base Sepolia, read by this browser every two minutes: its answer, "unavailable", or null before the first read or while none is pinned. */
export function useSettlementGuard(): GuardStatus | "unavailable" | null {
  const pinned = deployment().sessionGuard !== null;
  const [status, setStatus] = useState<GuardStatus | "unavailable" | null>(null);
  useEffect(() => {
    if (!pinned) return;
    let alive = true;
    const load = () => void readSettlementGuard().then(value => { if (alive) setStatus(value); }).catch(() => { if (alive) setStatus("unavailable"); });
    load();
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 120_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [pinned]);
  return pinned ? status : null;
}

/** What the Base Sepolia guard says, and whether the app's calendar says the same at that moment. */
export function settlementGuardNotice(status: GuardStatus | "unavailable" | null): string {
  const chain = DEFAULT_SETTLEMENT_CHAIN.name;
  if (status === null) return `Reading the session guard on ${chain}…`;
  if (status === "unavailable") return `The session guard on ${chain} could not be read just now.`;
  return `${guardText(status, shortTime, chain)} ${guardAgrees(status) ? "The app’s calendar says the same." : "The app’s calendar says otherwise at this moment; the contract is what the pools follow."} (read ${shortTime(status.readAt)})`;
}

/** The sentence the closed-session notice adds for the on-chain guard; null with no guard pinned or before its first read. */
export function guardNotice(status: GuardStatus | "unavailable" | null): string | null {
  if (status === null) return null;
  if (status === "unavailable") return "The session guard on Base could not be read just now.";
  return `${guardText(status, shortTime)} (read ${shortTime(status.readAt)})`;
}

/** A notice on every screen while the US session is closed or the NAV record is past its hour. */
export function NavDelayNotice() {
  const delay = useNavDelay();
  const session = useMarketSession();
  const closed = closedSessionNotice(session, delay);
  const guard = guardNotice(useGuardSession(Boolean(closed)));
  // One line with its reopening time; the full account of what waits and what still trades opens on demand.
  if (closed) return <details className="grb-delay-notice bg-notice" role="status"><summary><i aria-hidden="true" /><b>US market closed</b>{session?.nextOpenAt ? <span> · reopens {shortTime(session.nextOpenAt)}</span> : null}</summary><p>{closed}{guard && <> <span className="grb-guard-status">{guard}</span></>}</p></details>;
  if (!delay) return null;
  return <p className="grb-delay-notice" role="status"><b>NAV record delayed</b> The latest is from {shortTime(delay.effectiveAt)}, {delayText(delay.lateMs)} ago. Orders at the fund, new loans and the two NAV-guarded pools wait for the next record; the constant-product pool still trades, at a price that drifts from the NAV.</p>;
}

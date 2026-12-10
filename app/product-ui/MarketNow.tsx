"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { formatUsdMicros } from "@/lib/nav-display";
import { shortTime } from "@/lib/product-market";
import { NOT_DEPLOYED_MAINNET, deployment, mainnetDeployment } from "@/lib/deployment";
import { readDexNavGauge } from "@/lib/stocks/dex-nav-gauge";
import { formatDifference } from "@/lib/stocks/pool-prices";
import { feedHoursLine, feedsDetail, feedsHeadline, marketNowFromApi, marketNowFromRead, sessionCountdown, sessionWord, widestGap, type MarketNow } from "@/lib/story/market-now";
import { Icon } from "./Icons";
import { guardNotice, settlementGuardNotice, useGuardSession, useMarketSession, useSettlementGuard } from "./NavDelay";

// "Right now" (lib/story/market-now.ts): the US session, how long the NAV feeds have been frozen and
// the widest pool-to-feed gap, each with its state. Nothing is drawn before it is read: the server
// render says "Checking…", and a reading that fails says UNAVAILABLE with the reason.

/** A reading kept this long when a later one fails, shown as STALE with its time. */
const KEEP_MS = 10 * 60_000;

/** The gauge API first (one request, the server's failover); when it cannot answer, this browser reads Base itself. */
async function readMarketNow(): Promise<MarketNow> {
  try {
    const response = await fetch("/api/v1/mag7/dex-gauge", { cache: "no-store" });
    const fromApi = marketNowFromApi(await response.json());
    if (fromApi.state !== "unavailable") return fromApi;
  } catch { /* The API did not answer: the browser's own read follows. */ }
  return marketNowFromRead(await readDexNavGauge(null));
}

/** The feeds and pools now, read again each minute while the page is visible; null until the first read. */
export function useMarketNow(): { market: MarketNow | null; retry: () => void } {
  const [market, setMarket] = useState<MarketNow | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => void readMarketNow().then(next => {
      if (!alive) return;
      // A failed refresh keeps the last reading for ten minutes, marked stale, rather than blanking it.
      setMarket(previous => next.state === "unavailable" && previous && previous.state !== "unavailable" && Date.now() - Date.parse(previous.readAt) < KEEP_MS ? { ...previous, state: "stale" } : next);
    });
    load();
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 60_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [attempt]);
  return { market, retry: () => { setMarket(null); setAttempt(value => value + 1); } };
}

/** This browser's clock, read every `intervalMs`; 0 until mounted, so the server render claims no time. */
export function useClock(intervalMs = 15_000): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const read = () => setNow(Date.now());
    read();
    const timer = window.setInterval(read, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export type Tone = "live" | "stale" | "unavailable" | "checking";
const LABEL: Record<Tone, string> = { live: "LIVE", stale: "STALE", unavailable: "UNAVAILABLE", checking: "Checking…" };

/** LIVE, STALE or UNAVAILABLE (or that the reading is still on its way). */
export function StateBadge({ tone }: { tone: Tone }) {
  return <span className={`grb-state is-${tone}`}>{LABEL[tone]}</span>;
}

function Tile({ label, tone, value, children }: { label: string; tone: Tone; value: string; children?: ReactNode }) {
  return <article className={`grb-now-tile is-${tone}`}>
    <header><h3>{label}</h3><StateBadge tone={tone} /></header>
    <strong className="grb-now-value" aria-live="polite">{value}</strong>
    {children}
  </article>;
}

/** The three tiles. `market` and `retry` come from useMarketNow, so a page that also needs the reading shares it. */
export function NowTiles({ market, retry }: { market: MarketNow | null; retry: () => void }) {
  const session = useMarketSession();
  const now = useClock();
  const guardPinned = mainnetDeployment().sessionGuard !== null;
  const guard = guardNotice(useGuardSession(true));
  // The guard that is deployed today: on Base Sepolia, around the MAG7 NAV feed, read by both v4 pools.
  const sepoliaGuard = deployment().sessionGuard;
  const sepoliaStatus = useSettlementGuard();
  const countdown = session && now ? sessionCountdown(session, now) : null;
  const read = market && market.state !== "unavailable" ? market : null;
  const widest = read ? widestGap(read.rows) : null;
  const marketTone: Tone = !market ? "checking" : market.state;
  const readLine = read ? `${read.state === "stale" ? "Base could not be read again; this is the reading from" : read.source === "api" ? "Read from Base by Grabit’s server at" : "Read from Base by this browser at"} ${shortTime(read.readAt)}, block ${read.feedsBlock.toLocaleString("en-US")}.` : null;
  const failed = market?.state === "unavailable" ? <p className="grb-now-note">{market.reason} <button type="button" className="grb-inline-link" onClick={retry}>Try again</button></p> : null;

  return <div className="grb-now-grid">
    <Tile label="US stock session" tone={session ? "live" : "checking"} value={session ? sessionWord(session) : "Checking the session…"}>
      {countdown && <p className="grb-now-detail"><b>{countdown.label} {countdown.text}</b> · {shortTime(countdown.at)}</p>}
      {session && !countdown && <p className="grb-now-detail">No reopening time is known: this date is past the calendar Grabit carries.</p>}
      <details className="grb-now-more"><summary>How this is read</summary>
        {session && now ? <p className="grb-now-note">{feedHoursLine(now, shortTime)}. The NAV feeds also update overnight, from Sunday 20:00 to Friday 20:00 New York.</p> : null}
        {guardPinned
          ? <p className="grb-now-note">{guard ?? "Reading the session guard on Base…"}</p>
          : sepoliaGuard
            ? <p className="grb-now-note">By the app’s calendar, the one GrabitSessionGuard computes on chain. {settlementGuardNotice(sepoliaStatus)} On Base mainnet: {NOT_DEPLOYED_MAINNET.replace(/^N/, "n").replace(" on Base", "")}.</p>
            : <p className="grb-now-note">By the app’s calendar, the one GrabitSessionGuard computes on chain. The contract: {NOT_DEPLOYED_MAINNET.replace(/^N/, "n")}.</p>}
      </details>
    </Tile>

    <Tile label="Coinbase NAV feeds" tone={marketTone} value={read && session && now ? feedsHeadline(session, read.latestFeedUpdate, now) : market?.state === "unavailable" ? "Not read" : "Reading the feeds…"}>
      {read && <p className="grb-now-detail">Newest update {shortTime(read.latestFeedUpdate)}, oldest {shortTime(read.oldestFeedUpdate)}.{session && now ? feedsDetail(session, read.latestFeedUpdate, now, shortTime) : ""}</p>}
      {readLine && <details className="grb-now-more"><summary>How this is read</summary><p className="grb-now-note">{readLine}</p></details>}
      {failed}
    </Tile>

    <Tile label="Widest pool-to-feed gap" tone={marketTone} value={widest ? `${widest.symbol} ${formatDifference(widest.gapBps)}` : market?.state === "unavailable" ? "Not read" : "Reading the pools…"}>
      {widest && <p className="grb-now-detail">Its Aerodrome pool at {formatUsdMicros(widest.poolMicros, 2)}, its NAV feed at {formatUsdMicros(widest.navMicros, 2)}. The widest of the seven stocks.</p>}
      {widest && <p className="grb-now-note"><Link prefetch={false} className="grb-inline-link" href="/products/mag7#dex-gauge">All seven, pool against feed <Icon name="arrow" size={14} /></Link></p>}
      {failed}
    </Tile>
  </div>;
}

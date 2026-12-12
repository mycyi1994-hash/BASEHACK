"use client";

import { useEffect, useState } from "react";
import type { Composition } from "@/lib/stocks/basket";
import { frozenLabel, gaugeUnitsOf, readDexNavGauge, type GaugeIndicative, type GaugeIndicativeContract, type GaugeRead, type GaugeUnits } from "@/lib/stocks/dex-nav-gauge";
import { addressExplorerUrl } from "@/lib/stocks/mainnet";
import { formatDifference } from "@/lib/stocks/pool-prices";
import { parseComposition } from "@/lib/stocks/proof";
import { formatUsdMicros } from "@/lib/nav-display";
import { compositionForRecord, shortTime, type MarketSnapshot } from "@/lib/product-market";
import { Icon } from "./Icons";
import { useMarket } from "./MarketProvider";

type GaugeState = "loading" | "live" | "frozen" | "unavailable";
const LABEL: Record<GaugeState, string> = { loading: "Reading Base…", live: "Live", frozen: "NAV feeds frozen", unavailable: "Unavailable" };
/** The track runs from 2% below the NAV feed to 2% above; a gap beyond that sits at the end. */
const RANGE_BPS = 200;

/**
 * The units the basket is valued with: the displayed record's, else the latest evaluation's, else the
 * newest stored record's. Units change only at a quarterly re-fixing, so any of them is the current fixing's.
 */
export function gaugeUnitsForMarket(data: MarketSnapshot | null, composition: Composition | null = null): GaugeUnits | null {
  const fromRecord = composition ?? (data ? compositionForRecord(data) : null) ?? data?.latest?.composition ?? null;
  if (fromRecord) return gaugeUnitsOf(fromRecord);
  for (const entry of data?.history ?? []) {
    try { return gaugeUnitsOf(parseComposition(entry.canonical)); } catch { /* a document that does not parse is skipped */ }
  }
  return null;
}

/** Reads the feeds and the pools from this browser, as the publisher and the public API do. */
export function useDexNavGauge(units: GaugeUnits | null) {
  const key = units ? `${units.fixedAt}:${units.holdings.map(holding => holding.unitsWad).join(",")}` : "none";
  const [read, setRead] = useState<{ key: string; gauge: GaugeRead } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    readDexNavGauge(units).then(gauge => { if (!cancelled) setRead({ key, gauge }); });
    return () => { cancelled = true; };
    // The key stands for the units; a new object with the same units does not read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt]);
  const gauge = read?.key === key ? read.gauge : null;
  const state: GaugeState = !gauge ? "loading" : gauge.state;
  return { state, gauge, retry: () => { setRead(null); setAttempt(value => value + 1); } };
}

/**
 * The basket's units at the pools' 30-minute average while the US market is closed. Indicative: a
 * DEX price, not a NAV, shown beside the frozen NAV and never in its place.
 */
/** What the contract on Base says beside the app's figure, once GrabitIndicativeNav is pinned. */
function contractLine(contract: GaugeIndicativeContract | null): string {
  if (!contract) return "";
  if (contract.state === "unreadable") return ` ${contract.reason}.`;
  return contract.state === "matches" ? " The GrabitIndicativeNav contract on Base gives the same value at that block." : ` The GrabitIndicativeNav contract on Base answers differently at that block (${contract.status}); treat this figure with care.`;
}

function IndicativeValue({ indicative }: { indicative: GaugeIndicative }) {
  if (indicative.state === "unavailable") return <p className="grb-pool-summary" role="status">Indicative value while the market is closed: unavailable. {indicative.reason}</p>;
  const minutes = Math.round(indicative.windowSeconds / 60);
  const contract = indicative.contract;
  return <div className="grb-premium grb-indicative" role="group" aria-labelledby="indicative-title">
    <div className="grb-premium-head"><div><h3 id="indicative-title">{indicative.label} <span className="grb-badge is-muted">Indicative, not a NAV</span></h3><p>One share’s units at each pool’s {minutes}-minute average price: {formatUsdMicros(indicative.valueMicros, 4)}, against the last NAV of {formatUsdMicros(indicative.frozenNavMicros, 4)} from the frozen feeds</p></div><strong>{formatDifference(indicative.gapBps)}</strong></div>
    <p className="grb-caption">A reference for the hours the NAV feeds do not update, from Aerodrome pool prices at Base block {indicative.blockNumber.toLocaleString("en-US")}, {shortTime(indicative.blockTime)}, with the pools’ dollar stablecoin counted at $1. It is what recent traders paid in a thin market, not what the stocks will open at; no order, loan or settlement here uses it. It is not shown when a pool’s price history is shorter than {minutes} minutes, when a pool’s average is more than {(indicative.maxTickDeviation / 100).toFixed(0)}% from its last trade, or when the value is more than {(indicative.maxNavDeviationBps / 100).toFixed(0)}% from the last NAV.{contractLine(contract)}</p>
  </div>;
}

const at = (bps: number) => `${50 + Math.max(-RANGE_BPS, Math.min(RANGE_BPS, bps)) / RANGE_BPS * 50}%`;

/** DEX vs NAV: each c-token's deepest Base pool against its Coinbase NAV feed, and the basket at both. */
export function DexNavGaugeView({ units, composition = null }: { units?: GaugeUnits | null; composition?: Composition | null }) {
  const { data } = useMarket();
  const { state, gauge, retry } = useDexNavGauge(units === undefined ? gaugeUnitsForMarket(data, composition) : units);
  const live = gauge && gauge.state !== "unavailable" ? gauge : null;
  const basket = live?.basket;
  return <section className={`grb-proof-history grb-pool-check grb-dex-gauge${gauge?.state === "unavailable" ? " is-unavailable" : ""}`} id="dex-gauge" aria-labelledby="dex-gauge-title">
    <header className="grb-section-heading"><div><h2 id="dex-gauge-title">Base pools against the NAV feeds</h2><p>Each stock’s deepest Aerodrome pool on Base beside its Coinbase NAV feed, read by your browser now.</p></div><span className={`grb-check-chip is-${state === "live" ? "matched" : state === "frozen" ? "waiting" : state}`} aria-live="polite">{state === "live" ? <Icon name="check" size={15} /> : <i aria-hidden="true" />}{state === "frozen" && live?.feedsLive ? "US session closed" : LABEL[state]}</span></header>
    {live?.frozenSince && <p className="grb-inline-error" role="status">{frozenLabel(live.frozenSince, shortTime, live.feedsLive)}. {live.feedsLive ? "The feeds also update overnight (Sunday 20:00 to Friday 20:00 New York); Basegate records a NAV only in the US session, which reopens" : "The pools keep trading, so gaps are wider until the session reopens"}{live.session.nextOpenAt ? ` ${shortTime(live.session.nextOpenAt)}` : ""}.</p>}
    {gauge?.state === "unavailable" && <p className="grb-pool-summary" title={gauge.reason}><i aria-hidden="true" /><b>Base pools vs NAV feeds</b> unavailable<span className="grb-sr-only">: {gauge.reason}</span> <button className="grb-text-button" onClick={retry}>Try again</button></p>}
    {basket && (basket.state === "unavailable"
      ? <p className="grb-pool-summary">Basket: unavailable. {basket.reason}</p>
      : <div className="grb-premium">
        <div className="grb-premium-head"><div><h3>MAG7 at the pools</h3><p>One share’s units: {formatUsdMicros(basket.dexMicros, 4)} at the Base pools, {formatUsdMicros(basket.navMicros, 4)} at the NAV feeds</p></div><strong>{formatDifference(basket.gapBps)}</strong></div>
        <div className="grb-premium-track" role="img" aria-label={`The basket at pool prices is ${formatDifference(basket.gapBps)} from the NAV feeds; ${live.rows.map(row => `${row.symbol} ${formatDifference(row.gapBps)}`).join(", ")}.`}>
          <span className="grb-premium-nav" />
          {live.rows.map(row => <i key={row.symbol} className="is-range" title={`${row.symbol} ${formatDifference(row.gapBps)}`} style={{ left: at(row.gapBps) }} />)}
          <i style={{ left: at(basket.gapBps) }} />
        </div>
        <div className="grb-premium-scale" aria-hidden="true"><span>2% below</span><span style={{ left: "50%" }}>NAV feed</span><span>2% above</span></div>
        <p className="grb-caption">The round mark is the basket, the squares are the seven stocks. Units of the basket fixed {shortTime(basket.unitsFixedAt)}.</p>
      </div>)}
    {live?.indicative && <IndicativeValue indicative={live.indicative} />}
    {live && <details className="bg-fold bg-fold-inline"><summary>Per stock</summary><div className="grb-data-table-scroll"><table className="grb-table"><thead><tr><th>Token</th><th>NAV feed</th><th>Base pool</th><th>Gap</th><th>Feed updated</th></tr></thead><tbody>{live.rows.map(row => <tr key={row.symbol}><th scope="row">{row.symbol}</th><td>{formatUsdMicros(row.navMicros, 2)}</td><td><a className="grb-inline-tx" href={addressExplorerUrl(row.pool)} target="_blank" rel="noreferrer">{formatUsdMicros(row.poolMicros, 2)}<Icon name="external" size={12} /><span className="grb-sr-only"> {row.symbol} pool on Basescan (opens in a new tab)</span></a></td><td>{formatDifference(row.gapBps)}</td><td>{shortTime(row.feedUpdatedAt)}</td></tr>)}</tbody></table></div></details>}
    <p className="grb-caption">{live ? `Feeds read at Base block ${live.feeds.blockNumber.toLocaleString("en-US")}, pools at ${live.pools.blockNumber.toLocaleString("en-US")}, ${shortTime(live.pools.blockTime)}. ` : ""}The gap is the pool’s mid price against the feed’s answer, with the pool’s dollar stablecoin counted at $1; the basket is its units valued both ways. The feeds update during US market hours only, while the pools trade around the clock. The publisher refuses a NAV more than 1% from its value at the pools.</p>
  </section>;
}

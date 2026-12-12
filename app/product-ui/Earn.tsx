"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatUsdRounded } from "@/lib/nav-display";
import { CALL_DESK_RULES, CALL_DESK_TERMS, premiumPerShareMicros, premiumYield, strikeFor } from "@/lib/calls/desk";
import { PUT_DESK_RULES, PUT_DESK_TERMS, putPremiumPerShareMicros, putPremiumYield, putStrikeFor } from "@/lib/puts/desk";
import { formatWadPercent, readLending } from "@/lib/stocks/lending";
import { marketProducts } from "./MarketCatalog";
import { SessionWave, useSession } from "./Basegate";
import { fetchWhenDeployed, navApiDeployed, poolsApiDeployed } from "./deployedFetch";

type Curve = { line: string; guide?: string; earns: string; short: string };
/**
 * Each way to earn drawn as what it pays: a covered call's capped payoff, a put writer's floor, a v4 pool's
 * fees with the weekend pause, a range pool's bins, a loan's path to its liquidation line.
 */
export const CURVES: Record<string, Curve> = {
  calls: { short: "Calls", earns: "Premium", line: "M16 100 L124 36 L224 36", guide: "M124 12 V112" },
  puts: { short: "Puts", earns: "Premium", line: "M16 108 L96 44 L224 44", guide: "M96 12 V112" },
  "v4-pool": { short: "v4 pool", earns: "Fees", line: "M16 60 C32 32 48 32 64 60 S96 88 112 60 L152 60 C168 32 184 32 200 60 S216 84 224 72", guide: "M112 12 V112 M152 12 V112" },
  "range-pool": { short: "Range pool", earns: "Fees", line: "M16 100 C76 100 90 24 120 24 C150 24 164 100 224 100", guide: "M84 12 V112 M156 12 V112" },
  borrow: { short: "Lending", earns: "Interest", line: "M16 104 C80 100 140 78 224 44", guide: "M16 28 H224" },
};
const GROUPS = [
  { key: "options", title: "Options", ids: ["calls", "puts"] },
  { key: "liquidity", title: "Liquidity", ids: ["v4-pool", "range-pool"] },
  { key: "lending", title: "Lending", ids: ["borrow"] },
] as const;

/** A card's live reading: one headline figure, then two facts, the second with a bar when it is a share of something. */
type Fact = { name: string; value: string; share?: number };
type Figure = { value?: string; label?: string; facts?: Fact[] };
const percent = (fraction: number) => `${(fraction * 100).toFixed(2)}%`;
const pips = (value: number) => `${(value / 10_000).toFixed(2)}%`;
const whole = (fraction: number) => `${Math.round(fraction * 100)}%`;
const ratio = (part: unknown, total: unknown) => { const a = Number(part), b = Number(total); return Number.isFinite(a) && Number.isFinite(b) && b > 0 ? Math.min(1, a / b) : null; };

/**
 * What each card shows, read once the page has mounted: a week's premium at the latest NAV as the desks price it and how
 * much of the latest epoch was sold, what the v4 pool holds and its split, the range pool's price against the NAV, and the
 * lending rates. A read that fails leaves its part of the card out.
 */
function useEarnFigures(live: (id: string) => boolean): Record<string, Figure> {
  const [figures, setFigures] = useState<Record<string, Figure>>({});
  const calls = live("calls"), puts = live("puts"), pools = live("v4-pool") || live("range-pool"), lending = live("borrow");
  useEffect(() => {
    let alive = true;
    const put = (id: string, patch: Figure) => { if (alive) setFigures(previous => ({ ...previous, [id]: { ...previous[id], ...patch } })); };
    const json = (response: Response) => response.ok ? response.json() : null;
    if (calls || puts) fetchWhenDeployed(navApiDeployed(), "/api/v1/mag7", { cache: "no-store" }).then(json).then(body => {
      const nav = typeof body?.nav?.perShareMicros === "string" ? BigInt(body.nav.perShareMicros) : 0n;
      if (nav <= 0n) return;
      const strike = strikeFor(nav, CALL_DESK_TERMS.strikeBps);
      put("calls", { value: percent(premiumYield(premiumPerShareMicros(nav, strike, CALL_DESK_RULES.epochSeconds, CALL_DESK_TERMS), nav).week), label: "premium for a week" });
      const floor = putStrikeFor(nav, PUT_DESK_TERMS.strikeBps);
      put("puts", { value: percent(putPremiumYield(putPremiumPerShareMicros(nav, floor, PUT_DESK_RULES.epochSeconds, PUT_DESK_TERMS), floor).week), label: "premium for a week" });
    }).catch(() => {});
    // How much of the latest epoch each desk sold: the calls against the shares deposited, the puts against what the collateral covers.
    const desk = (id: "calls" | "puts", side: string, bps: number, total: "depositedSharesMicros" | "capacitySharesMicros") => fetchWhenDeployed(navApiDeployed(), `/api/v1/mag7/${id}`, { cache: "no-store" }).then(json).then(body => {
      const epoch = body?.currentEpoch, sold = epoch ? ratio(epoch.soldSharesMicros, epoch[total]) : null;
      put(id, { facts: [{ name: "Strike", value: `${bps / 100}% ${side} NAV` }, ...(sold === null ? [] : [{ name: `Sold, epoch ${epoch.id}`, value: whole(sold), share: sold }])] });
    }).catch(() => {});
    if (calls) void desk("calls", "above", CALL_DESK_TERMS.strikeBps, "depositedSharesMicros");
    if (puts) void desk("puts", "below", PUT_DESK_TERMS.strikeBps, "capacitySharesMicros");
    if (pools) fetchWhenDeployed(poolsApiDeployed(), "/api/v1/mag7/pools", { cache: "no-store" }).then(json).then(body => {
      type Pool = { id?: string; valueMicros?: string | null; navMicros?: string | null; priceMicros?: string | null; feePipsBySide?: { buy: number; sell: number } | null; holdings?: { mag7Micros: string; dusdMicros: string } | null };
      const list: Pool[] = Array.isArray(body?.pools) ? body.pools : [];
      const pegged = list.find(pool => pool.id === "mag7-dusd-v4");
      if (pegged?.valueMicros) {
        // The MAG7 side at the NAV, as a share of everything the pool holds.
        const basket = pegged.holdings && pegged.navMicros ? ratio(Number(pegged.holdings.mag7Micros) * Number(pegged.navMicros) / 1e6, pegged.valueMicros) : null;
        put("v4-pool", { value: formatUsdRounded(pegged.valueMicros), label: "in the pool", facts: [
          ...(pegged.feePipsBySide ? [{ name: "Swap fee now", value: pegged.feePipsBySide.buy === pegged.feePipsBySide.sell ? pips(pegged.feePipsBySide.buy) : `${pips(Math.min(pegged.feePipsBySide.buy, pegged.feePipsBySide.sell)).replace("%", "")}–${pips(Math.max(pegged.feePipsBySide.buy, pegged.feePipsBySide.sell))}` }] : []),
          ...(basket === null ? [] : [{ name: "Held as MAG7", value: whole(basket), share: basket }]),
        ] });
      }
      const range = list.find(pool => pool.id === "mag7-dusd-range");
      const fees = range?.feePipsBySide;
      if (fees) put("range-pool", { value: fees.buy === fees.sell ? pips(fees.buy) : `${pips(Math.min(fees.buy, fees.sell)).replace("%", "")}–${pips(Math.max(fees.buy, fees.sell))}`, label: "swap fee now", facts: [
        ...(range?.priceMicros ? [{ name: "Pool price", value: formatUsdRounded(range.priceMicros) }] : []),
        ...(range?.navMicros ? [{ name: "NAV", value: formatUsdRounded(range.navMicros) }] : []),
      ] });
    }).catch(() => {});
    if (lending) readLending(null).then(({ market }) => {
      const lent = ratio(market.borrowedMicros, market.suppliedMicros);
      put("borrow", { value: formatWadPercent(market.supplyRateWad), label: "lending rate a year", facts: [
        { name: "Borrow rate a year", value: formatWadPercent(market.borrowRateWad) },
        ...(lent === null ? [] : [{ name: "Lent out", value: whole(lent), share: lent }]),
      ] });
    }).catch(() => {});
    return () => { alive = false; };
  }, [calls, puts, pools, lending]);
  return figures;
}

/** What each strategy is, in the words of the directory and the detail panel. */
const ABOUT: Record<string, { kind: string; what: string; mark?: string }> = {
  calls: { kind: "Options", what: "Weekly premium", mark: "Strike" },
  puts: { kind: "Options", what: "Weekly premium", mark: "Strike" },
  "v4-pool": { kind: "Liquidity", what: "Pool balance", mark: "Market closed" },
  "range-pool": { kind: "Liquidity", what: "Current swap fee", mark: "Your bins" },
  borrow: { kind: "Lending", what: "Lending rate a year", mark: "Liquidation line" },
};
const GROUP_LINE: Record<string, string> = { options: "Weekly premiums", liquidity: "Pool fees", lending: "Interest" };
const GROUP_GLYPH: Record<string, string> = { options: "M4 16 L10 10 L13 13 L20 6 M15 6 H20 V11", liquidity: "M4 8 H18 L15 5 M20 16 H6 L9 19", lending: "M4 20 H20 M6 17 V11 M10 17 V11 M14 17 V11 M18 17 V11 M3 9 L12 4 L21 9 Z" };
/** The curve closed down to the chart's floor, for its fill. */
const area = (line: string) => { const end = line.trim().split(/[\s,]+/).slice(-2); const start = line.match(/M\s*(\d+)/)?.[1] ?? "16"; return `${line} L${end[0].replace(/[A-Z]/gi, "")} 120 L${start} 120 Z`; };

/** A strategy's profile, drawn in on mount: the curve and its fill reveal left to right, the guide flows, a glow breathes, a light sweeps. */
export function ProfileChart({ id, line, guide, mark, caption = "Strategy profile" }: { id: string; line: string; guide?: string; mark?: string; caption?: string }) {
  return <figure className="bg-earn-chart">
    <figcaption>{caption}</figcaption>
    <svg viewBox="0 0 240 124" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <clipPath id={`earn-reveal-${id}`}><rect className="bg-earn-reveal" x="0" y="0" width="240" height="124" /></clipPath>
        <linearGradient id={`earn-fill-${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#0b5cff" stopOpacity=".28" /><stop offset="1" stopColor="#0b5cff" stopOpacity=".02" /></linearGradient>
        <clipPath id={`earn-under-${id}`}><path d={area(line)} /></clipPath>
        <linearGradient id={`earn-shine-${id}`} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset=".5" stopColor="#fff" stopOpacity=".7" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
      </defs>
      {[30, 60, 90].map(y => <path key={y} className="bg-earn-grid" d={`M8 ${y} H232`} />)}
      {[64, 120, 176].map(x => <path key={x} className="bg-earn-grid" d={`M${x} 8 V120`} />)}
      {guide && <path className="bg-tile-guide bg-earn-flow" d={guide} />}
      <g clipPath={`url(#earn-reveal-${id})`}>
        <path className="bg-earn-area" d={area(line)} style={{ fill: `url(#earn-fill-${id})` }} />
        <path className="bg-earn-glow" d={line} />
        <path className="bg-tile-line" d={line} />
      </g>
      <g clipPath={`url(#earn-under-${id})`}><rect className="bg-earn-shine" x="-60" y="0" width="60" height="124" fill={`url(#earn-shine-${id})`} /></g>
    </svg>
    {mark && guide && <span className="bg-earn-mark" style={{ left: `${(Number(guide.match(/M\s*(\d+)/)?.[1] ?? 120) / 240 * 100).toFixed(1)}%` }}>{mark}</span>}
  </figure>;
}

/** Earn: a directory of every strategy that pays its holder, and the chosen one in detail beside it. */
export function EarnScreen() {
  const session = useSession();
  const products = new Map(marketProducts().map(product => [product.id, product]));
  const figures = useEarnFigures(id => Boolean(products.get(id)?.live));
  const ids = GROUPS.flatMap(group => group.ids).filter(id => products.has(id) && CURVES[id]);
  const [chosen, setChosen] = useState<string>(ids[0] ?? "calls");
  const product = products.get(chosen), curve = CURVES[chosen], about = ABOUT[chosen], figure = figures[chosen];
  return <div className="bg-earn">
    <header className="bg-earn-head"><h1 className="bg-earn-title">Earn</h1><div className="bg-earn-wave"><SessionWave session={session} /></div></header>
    <div className="bg-earn-board">
      {product && curve && <section className="bg-card bg-earn-detail" aria-labelledby="earn-detail-title" aria-live="polite">
        <header><h2>Strategy detail</h2><span className="bg-earn-chip">{about.kind}</span></header>
        <p className="bg-earn-name"><b id="earn-detail-title">{curve.short}</b><span>{about.what}</span></p>
        <strong className="bg-earn-big" key={`big-${chosen}`}>{figure?.value ?? "—"}</strong>
        <ProfileChart key={chosen} id={chosen} line={curve.line} guide={curve.guide} mark={about.mark} />
        {figure?.facts?.length ? <dl className="bg-earn-facts">{figure.facts.map(fact => <div key={fact.name}><dt>{fact.name}</dt>{fact.share !== undefined && <i aria-hidden="true"><i style={{ width: `${(fact.share * 100).toFixed(1)}%` }} /></i>}<dd>{fact.value}</dd></div>)}</dl> : null}
        <footer><small>Illustrative strategy profile</small><Link prefetch={false} href={product.href} className="grb-small-button">Open {curve.short} →</Link></footer>
      </section>}
      <section className="bg-card bg-earn-directory" aria-labelledby="earn-directory-title">
        <header><h2 id="earn-directory-title">Strategy directory</h2><span>{ids.length} strategies</span></header>
        <ul>{ids.map((id, at) => {
          const item = products.get(id)!, line = CURVES[id], info = ABOUT[id];
          const state = item.live ? "Live" : item.state;
          return <li key={id} style={{ animationDelay: `${(0.05 * at).toFixed(2)}s` }}>
            <button type="button" className={`bg-earn-row${id === chosen ? " is-chosen" : ""}`} aria-pressed={id === chosen} onClick={() => { setChosen(id); if (window.matchMedia("(max-width: 960px)").matches) document.querySelector(".bg-earn-detail")?.scrollIntoView({ behavior: "smooth", block: "start" }); }} aria-label={`${item.name}. ${item.chain}. ${info.what}. ${state}`}>
              <svg viewBox="0 0 240 120" aria-hidden="true"><path className="bg-tile-line" d={line.line} /></svg>
              <span><b>{line.short}</b><small>{info.kind} · {info.what}</small></span>
              <strong>{figures[id]?.value ?? ""}</strong>
              <i className={`bg-dot is-${item.live ? "live" : "off"}`} aria-hidden="true" />
              <svg className="bg-earn-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3 L11 8 L6 13" /></svg>
            </button>
          </li>;
        })}</ul>
      </section>
    </div>
    <div className="bg-card bg-earn-groups">
      {GROUPS.map(group => <section key={group.key} className="bg-earn-group" aria-labelledby={`earn-${group.key}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={GROUP_GLYPH[group.key]} /></svg>
        <span><h2 id={`earn-${group.key}`}>{group.title}</h2><small>{GROUP_LINE[group.key]}</small></span>
        <span className="bg-earn-members">{group.ids.map(id => <button type="button" key={id} onClick={() => setChosen(id)}>{CURVES[id].short}</button>)}</span>
      </section>)}
    </div>
  </div>;
}

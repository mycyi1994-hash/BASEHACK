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
const CURVES: Record<string, Curve> = {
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

/** Earn: every product that pays its holder, as the curve of what it pays, grouped by kind. */
export function EarnScreen() {
  const session = useSession();
  const products = new Map(marketProducts().map(product => [product.id, product]));
  const figures = useEarnFigures(id => Boolean(products.get(id)?.live));
  let index = 0;
  return <div className="bg-earn">
    <h1 className="bg-earn-title">Earn</h1>
    <div className="bg-card bg-earn-wave"><SessionWave session={session} /></div>
    <div className="bg-earn-groups">
      {GROUPS.map(group => <section key={group.key} className={`bg-earn-group is-${group.key}`} aria-labelledby={`earn-${group.key}`}>
        <h2 id={`earn-${group.key}`}>{group.title}</h2>
        <div className="bg-earn-cards">{group.ids.map(id => {
          const product = products.get(id);
          const curve = CURVES[id];
          if (!product || !curve) return null;
          const at = index++;
          const state = product.live ? "Live" : product.state;
          return <Link prefetch={false} key={id} href={product.href} className="bg-earn-card" style={{ animationDelay: `${(0.08 * at).toFixed(2)}s` }} aria-label={`${product.name}. ${product.chain}. Earns ${curve.earns.toLowerCase()}. ${state}`}>
            <svg viewBox="0 0 240 120" aria-hidden="true">
              {curve.guide && <path className="bg-tile-guide" d={curve.guide} />}
              <path className="bg-tile-line" pathLength={1} d={curve.line} style={{ animationDelay: `${(0.25 + 0.1 * at).toFixed(2)}s` }} />
              {product.live && <circle className="bg-earn-dot" r="5" style={{ offsetPath: `path("${curve.line}")`, animationDelay: `${(1.2 + 0.1 * at).toFixed(2)}s` }} />}
            </svg>
            <span className="bg-earn-foot"><b>{curve.short}</b><span className="bg-earn-chip">{curve.earns}</span><i className={`bg-dot is-${product.live ? "live" : "off"}`} aria-hidden="true" /></span>
            {figures[id]?.value && <span className="bg-earn-figure"><strong>{figures[id].value}</strong><small>{figures[id].label}</small></span>}
            {figures[id]?.facts?.length ? <span className="bg-earn-facts">{figures[id].facts.map(fact => <span key={fact.name}><small>{fact.name}</small>{fact.share !== undefined && <i aria-hidden="true"><i style={{ width: `${(fact.share * 100).toFixed(1)}%` }} /></i>}<b>{fact.value}</b></span>)}</span> : null}
          </Link>;
        })}</div>
      </section>)}
    </div>
  </div>;
}

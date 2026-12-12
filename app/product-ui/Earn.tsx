"use client";

import Link from "next/link";
import { marketProducts } from "./MarketCatalog";
import { SessionWave, useSession } from "./Basegate";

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

/** Earn: every product that pays its holder, as the curve of what it pays, grouped by kind. */
export function EarnScreen() {
  const session = useSession();
  const products = new Map(marketProducts().map(product => [product.id, product]));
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
          </Link>;
        })}</div>
      </section>)}
    </div>
  </div>;
}

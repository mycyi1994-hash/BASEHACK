"use client";

import { formatUsdMicros } from "@/lib/nav-display";
import { shortTime } from "@/lib/product-market";
import { BrandMark } from "../DesignElements";
import { Icon } from "./Icons";
import { MarketProvider, useMarket } from "./MarketProvider";
import { useRecordCheck } from "./useRecordCheck";

// A badge other sites can embed in an iframe. It runs the same browser check as the
// verification page: the visitor's browser reads Base Sepolia itself, not this server's word.

function Badge({ site }: { site: string }) {
  const { data, error, now } = useMarket();
  const { checks, state } = useRecordCheck(data, error);
  const record = checks?.record?.effectiveAt ? checks.record : data?.onchain?.effectiveAt ? data.onchain : null;
  // Past the hour the fund accepts a record, the badge says so instead of inviting an order.
  const late = Boolean(record?.effectiveAt && now && now - Date.parse(record.effectiveAt) > 3_600_000);
  const label = { matched: "NAV checked", failed: "Record needs attention", unavailable: "Not verified", waiting: "Checking the record…", loading: "Checking the record…" }[state];
  return <div className="grb-embed-card">
    <header><span className="grb-embed-brand"><BrandMark />Basegate</span><span className="grb-embed-network">Base Sepolia</span></header>
    <div className="grb-embed-product"><div className="grb-product-monogram" aria-hidden="true"><i /><i /><i /><i /><i /><i /></div><div><h1>MAG7 · Magnificent 7 Basket</h1><small>Seven US technology tokenized stocks</small></div></div>
    <div className="grb-embed-nav"><span>NAV per share</span><strong>{record ? formatUsdMicros(record.navPerShareMicros, 4) : "—"}</strong><small>{record ? `Recorded on Base Sepolia · ${shortTime(record.effectiveAt)}${late ? " · delayed: orders wait for the next record" : ""}` : "Reading the record on Base Sepolia…"}</small></div>
    <footer>
      <a className={`grb-check-chip is-${state}`} href={`${site}/products/mag7/transparency`} target="_blank" rel="noreferrer" aria-live="polite">{state === "matched" ? <Icon name="check" size={15} /> : <i aria-hidden="true" />}<span>{label}</span></a>
      <a className="grb-embed-invest" href={`${site}/products/mag7`} target="_blank" rel="noreferrer">{late ? "Details" : "Invest"} <Icon name="arrow" size={15} /><span className="grb-sr-only"> (opens Basegate in a new tab)</span></a>
    </footer>
    {/* The badge is framed on other sites, away from the app's footer: it carries its own short notice. */}
    <p className="grb-embed-note">Testnet demo: MAG7 and demo dollars have no value. Not an offer; not for U.S. persons.</p>
  </div>;
}

export default function EmbedBadge({ site }: { site: string }) {
  return <MarketProvider><main className="grb-app grb-embed"><Badge site={site} /></main></MarketProvider>;
}

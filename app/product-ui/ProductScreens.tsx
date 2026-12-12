"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatUsdMicros } from "@/lib/nav-display";
import { publicationStatus } from "@/lib/nav-status";
import { compositionForRecord, formatCountdown, nextRecordAt, publicationHistory, shortTime } from "@/lib/product-market";
import type { OnchainNav } from "@/lib/stocks/onchain";
import { PROOF_DEPLOYMENT } from "@/lib/stocks/proof";
import { POSITIONING } from "@/lib/positioning";
import { NOT_DEPLOYED, isDeployed } from "@/lib/deployment";
import { useMarket } from "./MarketProvider";
import { Icon } from "./Icons";
import { delayText, useNavDelay } from "./NavDelay";
import { PoolGapsLine } from "./PoolGaps";
import { PageGuide, designLink } from "./ProductShell";
import MarketChart from "./MarketChart";
import { InvestPanel } from "./InvestPanel";
import { FundHoldings, FundOverview, FundStats } from "./Fund";
import { ActivityProvider, MarketActivitySection, MarketPulse } from "./MarketActivity";
import Holdings from "./Holdings";
import { useRecordCheck } from "./useRecordCheck";
import { PriceSource } from "./PriceSource";
import PriceConfidence from "./PriceConfidence";
import { DexNavGaugeView } from "./DexNavGauge";
import { OneClickBuy } from "./OneClickBuy";
import { Contour, ProductTiles, SessionWave, useSession } from "./Basegate";

const MAG7_TARGET = { kind: "mag7" } as const;
import { UsageSinceLaunch } from "./Usage";

const VERIFY = "/products/mag7/transparency";

export function DataState() {
  const { error, data, loading, reload } = useMarket();
  if (!error && !data?.onchainError) return null;
  // With no registry pinned there is no record to confirm; the NAV line already says it is not deployed.
  if (!error && !isDeployed("registry")) return null;
  return <div className="grb-data-notice" role="status"><Icon name="info" /><span>{error ? data ? "Refresh unavailable. Showing the last loaded record." : "Market data could not be loaded." : "Price confirmation is unavailable. Showing the last available price."}</span><button disabled={loading} onClick={reload}>{loading ? "Refreshing…" : "Try again"}</button></div>;
}

/** Seconds to the next five-minute NAV record; once it is due, the market is read until it arrives. */
function useNextRecord(effectiveAt: string | null) {
  const { reload } = useMarket();
  const reloadRef = useRef(reload);
  useEffect(() => { reloadRef.current = reload; });
  const [clock, setClock] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const due = effectiveAt ? nextRecordAt(effectiveAt) : 0;
  useEffect(() => {
    if (!due) return;
    // The job starts on the boundary and the record is on the chain some seconds later.
    const timers = [15, 35, 60, 90, 130, 175].map(seconds => due + seconds * 1_000 - Date.now()).filter(wait => wait > 0).map(wait => window.setTimeout(() => reloadRef.current(), wait));
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [due]);
  if (!clock || !due) return null;
  if (clock < due) return `Next NAV in ${formatCountdown(due - clock)}`;
  // An hour-old record is not "about to" update: past three minutes the status says it is the last one.
  return clock < due + 180_000 ? "Recording the next NAV…" : null;
}

function NavValue({ hero = false }: { hero?: boolean }) {
  const delay = useNavDelay();
  const { data, now, error, loading } = useMarket();
  const { checks } = useRecordCheck(data, error);
  const read = checks?.record?.effectiveAt ? checks.record : null;
  // The record this browser read last stays while each refresh is read again, so the value does not blank.
  const [last, setLast] = useState<OnchainNav | null>(null);
  if (read && read !== last) setLast(read);
  // When this browser cannot read the chain, the record the server read from the pinned registry is shown, as unconfirmed here.
  const pinned = isDeployed("registry") && data?.registry.chainId === PROOF_DEPLOYMENT.chainId && data.registry.address?.toLowerCase() === PROOF_DEPLOYMENT.registry;
  const unconfirmed = !read && checks?.error && pinned && data?.onchain?.effectiveAt ? data.onchain : null;
  const record = read ?? unconfirmed ?? (checks ? null : last);
  const status = publicationStatus(record, data?.latest ?? null, now, Boolean(error || data?.onchainError));
  const next = useNextRecord(record && status.tone === "ready" ? record.effectiveAt : null);
  // A new record flashes the value: up in green, down in red. The first one read does not.
  const [seen, setSeen] = useState<{ at: string; nav: string } | null>(null);
  const [flash, setFlash] = useState<{ at: string; tone: "up" | "down" | "same" } | null>(null);
  if (record?.effectiveAt && seen?.at !== record.effectiveAt) {
    setSeen({ at: record.effectiveAt, nav: record.navPerShareMicros });
    if (seen) { const change = BigInt(record.navPerShareMicros) - BigInt(seen.nav); setFlash({ at: record.effectiveAt, tone: change > 0n ? "up" : change < 0n ? "down" : "same" }); }
  }
  // Customers see when the price was recorded; an older record reads "last recorded", not an error.
  const state = !isDeployed("registry") ? `NAV record: ${NOT_DEPLOYED}` : !data && loading ? "Loading…" : !record ? "Confirming the price…" : record === unconfirmed ? "Price confirmation unavailable" : status.tone === "ready" ? `Recorded on ${PROOF_DEPLOYMENT.name}` : delay ? `Delayed ${delayText(delay.lateMs)}: last recorded on ${PROOF_DEPLOYMENT.name}` : `Last recorded on ${PROOF_DEPLOYMENT.name}`;
  // On the home page the caption is one line under the price: what it is, and when it was recorded.
  const caption = hero && isDeployed("registry") && record && record !== unconfirmed ? `NAV per share, ${status.tone === "ready" ? "recorded" : "last recorded"} on ${PROOF_DEPLOYMENT.name}` : state;
  return <div className="grb-nav-summary"><div><span className="grb-label"><abbr title="Net asset value: what the tokenized stocks behind one share are worth">NAV</abbr> per share <span>/ USD</span></span>{!data && loading ? <strong className="grb-value"><i className="grb-skeleton is-hero" aria-hidden="true" /><span className="grb-sr-only">Loading</span></strong> : <strong key={flash?.at ?? "value"} className={`grb-value${flash ? ` is-${flash.tone}` : ""}`} title={record ? formatUsdMicros(record.navPerShareMicros, 4) : undefined}>{record ? formatUsdMicros(record.navPerShareMicros, 2) : "—"}</strong>}</div><div className="grb-nav-meta"><PriceSource>Priced from Coinbase’s Chainlink NAV feeds on Base</PriceSource><span className={`grb-status ${status.tone === "ready" && record !== unconfirmed ? "is-neutral" : "is-waiting"}`}><i />{caption}</span><time dateTime={record?.effectiveAt ?? undefined}>{record ? shortTime(record.effectiveAt) : ""}</time>{next && <span className="grb-live"><i aria-hidden="true" />{next}</span>}</div></div>;
}

function ProductIdentity({ compact = false }: { compact?: boolean }) {
  return <div className={`grb-product-identity${compact ? " is-compact" : ""}`}><div className="grb-product-monogram" aria-hidden="true"><i /><i /><i /><i /><i /><i /></div><div><span className="grb-ticker">MAG7 <span>Equity basket</span></span>{compact ? <h2>Magnificent 7 Basket</h2> : <h1>Magnificent 7 Basket</h1>}<p>Apple, Microsoft, NVIDIA, Amazon, Meta, Tesla and Alphabet.</p></div></div>;
}

/**
 * The MAG7 demo market: its NAV, the price source, the two-source comparison, the latest activity
 * and usage. The home page shows it under the primitives it demonstrates (app/product-ui/Home.tsx);
 * the design preview shows it under its own "Markets" title.
 */
export function MarketSection({ preview = false }: { preview?: boolean }) {
  const { data, loading } = useMarket();
  const composition = data ? compositionForRecord(data) : null;
  const points = data ? publicationHistory(data) : [];
  const detail = preview ? designLink("product") : "/products/mag7";
  const screen = <>
    {!preview && <PageGuide />}
    <DataState />
    <section id="market-fund-preview" tabIndex={-1} className="grb-market-feature" aria-label="Magnificent 7 Basket"><div className="grb-market-primary"><div className="grb-feature-title"><ProductIdentity compact /><Link prefetch={false} className="grb-button" href={preview ? detail : `${detail}#investment`}>Invest <Icon name="arrow" size={18} /></Link></div><NavValue />{!preview && <FundStats />}{!preview && <PoolGapsLine />}<MarketChart points={points} loading={loading} /><div className="grb-feature-bottom"><span>Equal weight <i /> Rebalanced quarterly <i /> Min. $10</span><span className="grb-badge">Demo fund</span></div></div><div className="grb-market-composition"><Holdings composition={composition} compact loading={loading} /></div></section>
    {!preview && <PriceConfidence compact />}
    {!preview && <MarketPulse />}
    {!preview && <UsageSinceLaunch compact />}
  </>;
  return preview ? screen : <ActivityProvider>{screen}</ActivityProvider>;
}

/**
 * Markets, the home page: the MAG7 basket under the session wave beside its order panel, then every
 * product as a tile. The design preview keeps its own example-account layout.
 */
export function MarketScreen({ preview = false }: { preview?: boolean }) {
  if (preview) return <><div className="grb-page-heading"><div><h1>Markets</h1><p>{POSITIONING.line}</p></div><span className="grb-badge">Example account view</span></div><MarketSection preview /></>;
  return <ActivityProvider><HomeScreen /></ActivityProvider>;
}

function HomeScreen() {
  const { data, loading } = useMarket();
  const session = useSession();
  const points = data ? publicationHistory(data) : [];
  return <div className="bg-home">
    <h1 className="grb-sr-only">Markets</h1>
    <p className="bg-line grb-sr-only">{POSITIONING.line}</p>
    <DataState />
    <div className="bg-top">
      <section id="market-fund-preview" className="bg-card bg-feature" aria-label="Magnificent 7 Basket">
        <Contour />
        <SessionWave session={session} />
        <div className="bg-feature-body">
          <Link prefetch={false} href="/products/mag7" className="bg-identity">Magnificent 7 Basket · MAG7<small className="grb-sr-only">MAG7 · Apple, Microsoft, NVIDIA, Amazon, Meta, Tesla, Alphabet</small></Link>
          <NavValue hero />
          <MarketChart points={points} loading={loading} bare />
          <FundStats />
        </div>
      </section>
      <aside className="bg-side" aria-label="Invest in MAG7"><InvestPanel /></aside>
    </div>
    <ProductTiles session={session} />
  </div>;
}

export function ProductScreen({ preview = false, orderPanel, holding = false }: { preview?: boolean; orderPanel?: ReactNode; holding?: boolean }) {
  const { data, loading } = useMarket();
  const composition = data ? compositionForRecord(data) : null;
  const points = data ? publicationHistory(data) : [];
  const screen = <><Link prefetch={false} className="grb-breadcrumb" href={holding ? designLink("portfolio") : preview ? designLink("markets") : "/"}><Icon name="back" size={16} />{holding ? "Your portfolio" : "All markets"}</Link><div className="grb-product-heading"><ProductIdentity />{preview ? <span className="grb-badge">Example account view</span> : <div className="grb-page-actions"><Link prefetch={false} className="grb-pill" href={VERIFY}><Icon name="check" size={15} />Transparency</Link><a className="grb-button" href="#investment">Invest<Icon name="arrow" size={16} /></a></div>}</div>
    <nav className="grb-product-sections" aria-label="Product sections">{!preview && <a href="#overview">Overview</a>}{!preview && <a href="#activity">Activity</a>}{!preview && <Link prefetch={false} href="/borrow">Borrow <Icon name="arrow" size={14} /></Link>}<a href="#holdings">Holdings</a>{!preview && <Link prefetch={false} href="/pools">Pools <Icon name="arrow" size={14} /></Link>}<Link prefetch={false} href={VERIFY}>Transparency <Icon name="external" size={14} /></Link></nav>
    {!preview && <PageGuide />}{preview && <div className={`grb-mobile-entry${holding ? " is-holding" : ""}`}><a className="grb-button" href="#investment">View investment panel<Icon name="arrow" size={16} /></a></div>}<DataState />
    <div className={`grb-detail-layout${holding ? " is-holding" : ""}`}><div className="grb-detail-content"><section className="grb-price-surface" aria-label="Basket value"><NavValue /><MarketChart points={points} loading={loading} /></section>{!preview && <FundOverview />}{!preview && <DexNavGaugeView />}{!preview && <OneClickBuy id="one-click" target={MAG7_TARGET} title="Buy the seven stocks directly" intro="The real Coinbase tokenized stocks on Base mainnet, in MAG7’s equal weights, bought with USDC from your own wallet through the Aerodrome pools." />}{!preview && <MarketActivitySection />}<div id="holdings" className="grb-composition-surface">{preview ? <Holdings composition={composition} loading={loading} /> : <FundHoldings />}</div>
    </div><div className="grb-detail-aside" id="investment">{orderPanel ?? <InvestPanel />}</div></div>
  </>;
  return preview ? screen : <ActivityProvider>{screen}</ActivityProvider>;
}

"use client";

import { useEffect, useState } from "react";
import { fundValueMicros } from "@/lib/demo/basket";
import { DEMO_ORDER_EVENT, formatSharesShort } from "@/lib/demo/format";
import { formatUsdMicros, formatUsdRounded } from "@/lib/nav-display";
import { compositionForRecord, publicationHistory, shortTime, signedPercent, sinceFirstRecord } from "@/lib/product-market";
import { PROOF_DEPLOYMENT } from "@/lib/stocks/proof";
import { NOT_DEPLOYED, explorerUrlOf, isFundDeployed } from "@/lib/deployment";
import { POOL_FEE_BPS, describePremium, readPoolMarket, type PoolMarket } from "@/lib/stocks/fund";
import { gapsOf, poolRead, withPoolRead, type PoolGapId } from "@/lib/stocks/pool-gaps";
import { useMarket } from "./MarketProvider";
import { BasketTable, useRecordComposition } from "./Basket";
import { Icon, Skeleton } from "./Icons";
import Holdings from "./Holdings";
import { useNotePoolRead, usePools } from "./PoolGaps";
import { fetchWhenDeployed } from "./deployedFetch";

// Fund figures for MAG7, all from Base Sepolia: size and shares outstanding from the NAV record,
// the wallets holding MAG7 from the fund contract, and the last 24 hours of orders at the fund from
// its events. Demo dollars (dUSD) only; totals, never single orders.

type Flows = { investedMicros: string; redeemedMicros: string; orders: number; complete: boolean; since: string };
type FundSnapshot = { sharesOutstandingMicros: string; investors: number; last24h: Flows | null };

const digits = (value: unknown): value is string => typeof value === "string" && /^\d{1,30}$/.test(value);
const day = (value: string) => new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function decodeFund(value: unknown): FundSnapshot {
  const body = value as FundSnapshot;
  if (!body || !digits(body.sharesOutstandingMicros) || !Number.isSafeInteger(body.investors)) throw new Error("The fund response is incomplete.");
  const flows = body.last24h;
  const last24h = flows && digits(flows.investedMicros) && digits(flows.redeemedMicros) && Number.isSafeInteger(flows.orders) && typeof flows.since === "string" ? { investedMicros: flows.investedMicros, redeemedMicros: flows.redeemedMicros, orders: flows.orders, complete: flows.complete === true, since: flows.since } : null;
  return { sharesOutstandingMicros: body.sharesOutstandingMicros, investors: body.investors, last24h };
}

/** Loads the fund totals, refreshing every minute and after an order on this page. */
function useFundTotals() {
  const [state, setState] = useState<{ fund: FundSnapshot | null; loadedAt: number; failed: boolean }>({ fund: null, loadedAt: 0, failed: false });
  useEffect(() => {
    let active: AbortController | null = null;
    const load = () => {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      fetchWhenDeployed(isFundDeployed(), "/api/fund", { cache: "no-store", signal: controller.signal })
        .then(async response => { if (!response.ok) throw new Error("unavailable"); return decodeFund(await response.json()); })
        .then(fund => { if (active === controller) setState({ fund, loadedAt: Date.now(), failed: false }); })
        .catch(() => { if (active === controller && !controller.signal.aborted) setState(previous => ({ ...previous, failed: true })); });
    };
    load();
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 60_000);
    window.addEventListener(DEMO_ORDER_EVENT, load);
    return () => { window.clearInterval(timer); window.removeEventListener(DEMO_ORDER_EVENT, load); active?.abort(); active = null; };
  }, []);
  return state;
}

/** The MAG7/dUSD pool's price read from Base Sepolia, refreshing every minute and after an order. */
function usePoolMarket() {
  const [state, setState] = useState<{ market: PoolMarket | null; failed: boolean }>({ market: null, failed: false });
  useEffect(() => {
    let cancelled = false;
    const load = () => readPoolMarket()
      .then(market => { if (!cancelled) setState({ market, failed: false }); })
      .catch(() => { if (!cancelled) setState(previous => ({ ...previous, failed: true })); });
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    window.addEventListener(DEMO_ORDER_EVENT, load);
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener(DEMO_ORDER_EVENT, load); };
  }, []);
  return state;
}

function useFundFigures() {
  const { data, loading } = useMarket();
  const totals = useFundTotals();
  const record = data?.onchain?.effectiveAt && !data.onchainError ? data.onchain : null;
  const nav = record ? BigInt(record.navPerShareMicros) : null;
  const recorded = record && digits(record.sharesOutstandingMicros) ? BigInt(record.sharesOutstandingMicros) : 0n;
  const live = totals.fund ? BigInt(totals.fund.sharesOutstandingMicros) : null;
  // The count recorded on Base Sepolia with this NAV; before the first such record, the fund contract's own total.
  const shares = recorded > 0n ? recorded : live;
  const size = nav !== null && shares !== null ? fundValueMicros(shares, nav) : null;
  const since = data ? sinceFirstRecord(publicationHistory(data)) : null;
  // Before the first reads return: placeholders, not dashes. A later refresh keeps the figures shown.
  const pending = (!data && loading) || (!totals.fund && !totals.failed);
  return { ...totals, record, shares, onChain: recorded > 0n, size, since, pending, marketPending: !data && loading };
}

const tone = (percent: number | undefined) => percent === undefined || Math.round(percent * 100) === 0 ? "" : percent > 0 ? "grb-positive" : "grb-negative";

/** Three headline figures for the market card; the chart above it shows the return. */
export function FundStats() {
  const figures = useFundFigures();
  const flows = figures.fund?.last24h ?? null;
  const net = flows ? BigInt(flows.investedMicros) - BigInt(flows.redeemedMicros) : null;
  const wait = (width: number) => figures.pending ? <Skeleton width={width} /> : "—";
  return <dl className="grb-fund-stats" aria-label="MAG7 fund figures" aria-busy={figures.pending}>
    <div><dt>Fund size</dt><dd>{figures.size === null ? wait(76) : formatUsdRounded(figures.size)}</dd></div>
    <div><dt>Holders</dt><dd>{figures.fund ? figures.fund.investors.toLocaleString("en-US") : wait(34)}</dd></div>
    <div><dt>Net flows, 24h</dt><dd className={net === null || net === 0n ? "" : net > 0n ? "grb-positive" : "grb-negative"}>{net === null ? wait(64) : `${net > 0n ? "+" : ""}${formatUsdRounded(net)}`}</dd></div>
  </dl>;
}

const FEE_PPM = Number(POOL_FEE_BPS) * 100;
/** The gauge runs from 1% below the NAV to 1% above. */
const GAUGE_PPM = 10_000;

const capitalized = (text: string) => text === "at the NAV" ? "At the NAV" : text;

const MARKS: Record<PoolGapId, string> = { "mag7-dusd": "is-cp", "mag7-dusd-v4": "is-v4", "mag7-dusd-range": "is-range" };

/**
 * The pools' prices against the NAV on one scale, with the band of the constant-product pool's 0.3%
 * fee around the NAV: inside it a trade through that pool costs more than the gap, beyond it the
 * keeper can close it. The pools come from the page's shared read of the public pools API, with the
 * constant-product pool as `market` read it from Base Sepolia when that read is later and against the same NAV.
 */
export function PremiumGauge({ market }: { market: PoolMarket | null }) {
  useNotePoolRead("mag7-dusd", market?.block ?? null, market?.priceMicros ?? null, market?.navMicros ?? null);
  const pools = usePools();
  const held = pools?.reads ?? [];
  const rows = gapsOf(market ? withPoolRead(held, poolRead("mag7-dusd", market.block, market.priceMicros, market.navMicros)) : held);
  const classic = rows.find(row => row.id === "mag7-dusd");
  if (!classic) return null;
  const ppm = Number(classic.premiumPpm);
  const at = (value: number) => `${50 + Math.max(-GAUGE_PPM, Math.min(GAUGE_PPM, value)) / GAUGE_PPM * 50}%`;
  const inside = Math.abs(ppm) <= FEE_PPM;
  const tone = inside ? undefined : ppm > 0 ? "grb-positive" : "grb-negative";
  const summary = rows.map(row => `${row.name}: ${describePremium(row.premiumPpm)}`).join("; ");
  return <div className="grb-premium">
    <div className="grb-premium-head">
      <div><h3>{rows.length > 1 ? "Pool prices against the NAV" : "Pool price against the NAV"}</h3><p>NAV {formatUsdMicros(classic.navMicros, 2)} · {rows.length > 1 ? "each pool’s mid price, before its fee" : `${formatUsdMicros(classic.priceMicros, 2)} in the MAG7/dUSD pool`}</p></div>
      {rows.length === 1 && <strong className={tone}>{capitalized(describePremium(classic.premiumPpm))}</strong>}
    </div>
    <div className="grb-premium-track" role="img" aria-label={`${summary}. The shaded band is the constant-product pool’s 0.3% fee, ${inside ? "and its price is inside it" : "and its price is outside it"}.`}>
      <span className="grb-premium-band" style={{ left: at(-FEE_PPM), width: `${FEE_PPM / GAUGE_PPM * 100}%` }} />
      <span className="grb-premium-nav" />
      {[...rows].reverse().map(row => <i key={row.id} className={MARKS[row.id]} style={{ left: at(Number(row.premiumPpm)) }} />)}
    </div>
    <div className="grb-premium-scale" aria-hidden="true"><span>1% below</span><span style={{ left: at(-FEE_PPM) }}>−0.3%</span><span style={{ left: "50%" }}>NAV</span><span style={{ left: at(FEE_PPM) }}>+0.3%</span><span>1% above</span></div>
    {rows.length > 1 && <ul className="grb-premium-pools" aria-label="Each pool against the NAV">
      {rows.map(row => <li key={row.id}><i className={MARKS[row.id]} aria-hidden="true" /><span>{row.name}</span><span>{formatUsdMicros(row.priceMicros, 2)}</span>
        <b className={row.id === "mag7-dusd" ? tone : undefined}>{capitalized(describePremium(row.premiumPpm))}</b></li>)}
    </ul>}
    <p className="grb-caption">{inside ? "The constant-product pool’s gap is smaller than its 0.3% trading fee." : "The constant-product pool’s gap exceeds its 0.3% trading fee. Compare the pool quote with the fund price before placing an order."}{rows.length > 1 ? " The v4 and range pools are held to the NAV by their hooks." : ""}</p>
  </div>;
}

/** The fund overview on the MAG7 page: figures and key facts. */
export function FundOverview() {
  const figures = useFundFigures();
  const pool = usePoolMarket();
  const { data } = useMarket();
  const { fund, since, record } = figures;
  const entry = record ? [data?.latest?.publication, ...(data?.history ?? [])].find(item => item?.holdingsHash.toLowerCase() === record.holdingsHash.toLowerCase()) : null;
  const tx = entry?.txHash && /^0x[0-9a-f]{64}$/i.test(entry.txHash) ? entry.txHash : null;
  const unavailable = figures.failed && !fund;
  const flows = fund?.last24h ?? null;
  const net = flows ? BigInt(flows.investedMicros) - BigInt(flows.redeemedMicros) : null;
  return <section id="overview" className="grb-fund" aria-labelledby="fund-title">
    <header className="grb-section-heading"><div><h2 id="fund-title">Fund overview</h2></div></header>
    {unavailable && <p className="grb-inline-error" role="status">Fund figures are unavailable right now. The NAV and verification are not affected.</p>}
    <div className="grb-fund-grid" aria-busy={figures.pending}>
      <article><span>Fund size</span><strong>{figures.size === null ? figures.pending ? <Skeleton width={96} /> : "—" : formatUsdRounded(figures.size)}</strong><small>{figures.shares === null ? figures.pending ? <Skeleton width="80%" /> : "Unavailable" : `${formatSharesShort(figures.shares)} shares, recorded on Base Sepolia`}</small></article>
      <article><span>Holders</span><strong>{fund ? fund.investors.toLocaleString("en-US") : figures.pending ? <Skeleton width={40} /> : "—"}</strong><small>{!fund ? figures.pending ? <Skeleton width="70%" /> : "Unavailable" : "Wallets holding MAG7 on Base Sepolia"}</small></article>
      <article><span>Net flows, 24h</span><strong className={net === null || net === 0n ? "" : net > 0n ? "grb-positive" : "grb-negative"}>{net === null ? figures.pending ? <Skeleton width={80} /> : "—" : `${net > 0n ? "+" : ""}${formatUsdRounded(net)}`}</strong><small>{flows ? `${formatUsdRounded(flows.investedMicros)} in · ${formatUsdRounded(flows.redeemedMicros)} out${flows.complete ? "" : ` since ${shortTime(flows.since)}`}` : figures.pending ? <Skeleton width="85%" /> : "Unavailable"}</small></article>
      <article><span>Since launch</span><strong className={tone(since?.percent)}>{since ? signedPercent(since.percent) : figures.marketPending ? <Skeleton width={72} /> : "—"}</strong><small>{since ? `From ${formatUsdRounded(since.first.micros)} on ${day(since.first.at)}` : figures.marketPending ? <Skeleton width="60%" /> : "Unavailable"}</small></article>
    </div>
    {(pool.market || pool.failed) && <PremiumGauge market={pool.market} />}
    <details className="bg-fold bg-fold-inline bg-terms"><summary>Fund terms</summary><dl className="grb-fund-facts">
      <div><dt>Launch date</dt><dd>{since ? day(since.first.at) : "—"}</dd></div>
      <div><dt>Minimum order</dt><dd>$10 in demo dollars</dd></div>
      <div><dt>Management fee</dt><dd>0.00%</dd></div>
      <div><dt>Rebalancing</dt><dd>Quarterly, back to equal weight</dd></div>
      <div><dt>Price source</dt><dd>Coinbase Chainlink NAV feeds on Base, every 5 minutes</dd></div>
      <div><dt>Share token</dt><dd>{explorerUrlOf("fund", "token") ? <a className="grb-inline-tx" href={explorerUrlOf("fund", "token")!} target="_blank" rel="noreferrer">MAG7 on Base Sepolia<Icon name="external" size={12} /><span className="grb-sr-only"> (opens in a new tab)</span></a> : NOT_DEPLOYED}</dd></div>
      <div><dt>Holds</dt><dd>No real stocks or money: a demo basket priced from Coinbase tokenized stocks</dd></div>
      <div><dt>Last NAV record</dt><dd>{record ? <a className="grb-inline-tx" href={tx ? `${PROOF_DEPLOYMENT.explorerUrl}/tx/${tx}` : explorerUrlOf("registry") ?? PROOF_DEPLOYMENT.explorerUrl} target="_blank" rel="noreferrer">{shortTime(record.effectiveAt)} · Basescan<Icon name="external" size={12} /><span className="grb-sr-only"> (opens in a new tab)</span></a> : "—"}</dd></div>
    </dl></details>
  </section>;
}

/** Holdings, as on a fund factsheet: what all shares outstanding hold of each tokenized stock. Before the first share, per share. */
export function FundHoldings() {
  const figures = useFundFigures();
  const { data, loading } = useMarket();
  const { composition } = useRecordComposition();
  if (!composition || figures.shares === null || figures.shares <= 0n) return <Holdings composition={data ? compositionForRecord(data) : null} loading={loading} />;
  return <section className="grb-fund-holdings" aria-labelledby="holdings-title">
    <header className="grb-section-heading"><div><h2 id="holdings-title">Holdings</h2><p>All {formatSharesShort(figures.shares)} MAG7 shares, looked through to each stock at the recorded prices as of {shortTime(composition.asOf)}.</p></div><span className="grb-count">{composition.holdings.length} assets</span></header>
    <BasketTable composition={composition} sharesMicros={figures.shares} label="Fund holdings" />
    <p className="grb-caption">Equal weight at each quarterly rebalance; weights move with prices. On testnet no tokenized stocks are bought.</p>
  </section>;
}

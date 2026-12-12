"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatUsdMicros, formatUsdRounded } from "@/lib/nav-display";
import { DEMO_ORDER_EVENT, formatShares, formatSharesShort, parseShares } from "@/lib/demo/format";
import { waitLabel } from "@/lib/product-market";
import { parseUsd } from "@/lib/stocks/wallet";
import {
  FUND_CLAIM_MICROS, FUND_DEPLOYMENT, FUND_WALLET_CHAIN, POOL_FEE_BPS, dollarsFor, fundCalls, fundErrorMessage, fundExplorer, fundFill, poolCalls, waitForFundReceipt, withSlippage,
  type PoolMarket,
} from "@/lib/stocks/fund";
import {
  changeWad, formatSharePpm, formatYield, liquidityCalls, liquidityErrorMessage, liquidityFill, liquidityPosition, lpTokenValueMicros, minimumDollarsOnly, poolLaunchedAt,
  pairedDollars, pairedShares, poolValueMicros, quoteAddLiquidity, quoteRemoveLiquidity, readLiquidity, readPoolYield, splitDollarsOnly,
  type LiquidityAccount, type LiquidityFill, type PoolLiquidity, type PoolYield,
} from "@/lib/stocks/liquidity";
import { Icon, Skeleton } from "./Icons";
import GasNotice from "./GasNotice";
import { useMarket } from "./MarketProvider";
import { PremiumGauge } from "./Fund";
import { plain } from "./Lending";
import { ActivityProvider, PoolActivitySection, dayWindow, useActivityDay } from "./MarketActivity";
import { useWalletAccount } from "./WalletAccount";
import { TxLink, sendFromWallet, useWalletProvider, useWalletChain, type Provider } from "./WalletInvest";
import { TxSteps, WalletGate, orderDeadline, runPlan, useUnmountSignal, type PlanProgress, type PlanStep, type StepState, type TxStep } from "./LiquidityParts";
import { v4PoolDeployment, formatFeePips, v4Calls, v4ErrorMessage, v4Fill, v4ValueMicros, v4WithdrawEstimate, type V4Amounts } from "@/lib/stocks/v4-liquidity";
import { allocateShares, binTicksFor, drawingProblem, ownAboveShare, ownBins, ownSides, planRange, planStrategy, strategyById } from "@/lib/stocks/lp-strategy";
import { rangePoolDeployment, RangePriceMoved, assertRangePriceNear, openLimits, rangeCalls, rangeErrorMessage, rangeFill } from "@/lib/stocks/range-liquidity";
import { V4LiquidityPanel, V4PoolGuide, V4PoolOverview, useV4Pool, v4Position, type V4Reader } from "./PoolsV4";
import { ClosedMarketRule } from "./PoolSession";
import { PoolResults } from "./PoolResults";
import { DEFAULT_CHOICE, SHAPE_LABELS, ShapeEditingProvider, StrategyChart, StrategyPicker, ownRangeOf, strategyPercent, useShapeEditing, type StrategyChoice } from "./PoolStrategy";
import { RangePositions, useRangePool, type RangeReader } from "./PoolsRange";
import type { RangePosition } from "@/lib/stocks/range-liquidity";
import { PageGuide } from "./ProductShell";

/** The pools as lib/deployment.ts pins them; null until each is deployed on Base Sepolia. */
const V4_POOL_DEPLOYMENT = v4PoolDeployment();
const RANGE_POOL_DEPLOYMENT = rangePoolDeployment();
/** When the constant-product pool opened (lib/deployment.ts); this page is shown only once it is deployed. */
const POOL_LAUNCHED_AT = poolLaunchedAt() ?? "";

// Providing liquidity to the MAG7/dUSD pool on Base Sepolia from your wallet: deposit MAG7 and
// demo dollars at the pool's ratio (or demo dollars alone, half invested at the fund at the NAV),
// receive the pool's LP token and earn the 0.3% fee on every trade; withdraw both, or have the MAG7
// redeemed at the NAV. Demo dollars and MAG7 have no value.

const ONE = 1_000_000n;
const FEE_PERCENT = `${POOL_FEE_BPS / 100n}.${(POOL_FEE_BPS % 100n).toString().padStart(2, "0")}%`;
const usd = (micros: bigint) => formatUsdMicros(micros, 2);
const mag7 = (micros: bigint) => `${formatShares(micros)} MAG7`;
/** A price in micros as dollars per MAG7, for the shape grid's labels. */
const usdOf = (micros: bigint | null | undefined) => micros ? Number(micros) / 1e6 : null;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

type Snapshot = { owner: string | null; pool: PoolLiquidity; account: LiquidityAccount | null };
type Reader = { snapshot: Snapshot | null; failure: string | null; watermark: number; raise: (block: number) => void; retry: () => void };

/**
 * The pool, and the connected wallet's place in it, read at one block: every minute while nothing
 * is being sent, and again from the block of any transaction on the page.
 */
function usePool(owner: string | null, paused: boolean): Reader {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [watermark, setWatermark] = useState(0);
  useEffect(() => {
    let cancelled = false;
    readLiquidity(owner, { minBlock: watermark })
      .then(result => { if (!cancelled) { setSnapshot({ owner, ...result }); setFailure(null); } })
      .catch(error => { if (!cancelled) setFailure(liquidityErrorMessage(error)); });
    return () => { cancelled = true; };
  }, [owner, watermark, reload]);
  useEffect(() => {
    const onOrder = (event: Event) => { const block = (event as CustomEvent<{ block?: number }>).detail?.block; if (typeof block === "number") setWatermark(current => Math.max(current, block)); };
    window.addEventListener(DEMO_ORDER_EVENT, onOrder);
    return () => window.removeEventListener(DEMO_ORDER_EVENT, onOrder);
  }, []);
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => { if (!document.hidden) setReload(value => value + 1); }, 60_000);
    return () => window.clearInterval(timer);
  }, [paused]);
  return { snapshot, failure, watermark, raise: block => setWatermark(current => Math.max(current, block)), retry: () => setReload(value => value + 1) };
}

/** The fees providers earned over the last seven days, read from the pool's state then and now; every ten minutes. */
function usePoolYield() {
  const [state, setState] = useState<{ value: PoolYield | null; failed: boolean; loaded: boolean }>({ value: null, failed: false, loaded: false });
  useEffect(() => {
    let cancelled = false;
    const load = () => readPoolYield()
      .then(value => { if (!cancelled) setState({ value, failed: false, loaded: true }); })
      .catch(() => { if (!cancelled) setState(previous => ({ ...previous, failed: true, loaded: true })); });
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 600_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);
  return state;
}

/** "7 days", or "since 25 Sept" while the pool is younger. */
function windowLabel(growth: PoolYield) {
  return Date.parse(POOL_LAUNCHED_AT) / 1000 >= growth.fromTime - 60 ? `since ${new Date(POOL_LAUNCHED_AT).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}` : `${Math.round((growth.toTime - growth.fromTime) / 86_400)} days`;
}

const signedYield = (wad: bigint) => `${wad > 0n ? "+" : ""}${formatYield(wad)}`;

/** An LP token's value change at the NAV over the window, against holding the same tokens outside the pool. */
function performance(growth: PoolYield | null, navStale = false): string {
  const pooled = growth ? changeWad(growth.lpValueFromMicros, growth.lpValueToMicros) : null;
  const held = growth ? changeWad(growth.lpValueFromMicros, growth.heldValueToMicros) : null;
  // Both ends are valued at a NAV record, so a stale one leaves nothing to compare until the next.
  if (pooled === null || held === null) return navStale ? "Waiting for the next NAV record" : "—";
  return `${signedYield(pooled)}, against ${signedYield(held)} holding the same tokens`;
}

/** The fee window, in words: the last seven days, or since the first deposit. */
function yieldWindow(growth: PoolYield) {
  const days = Math.round((growth.toTime - growth.fromTime) / 86_400);
  return Date.parse(POOL_LAUNCHED_AT) / 1000 >= growth.fromTime - 60 ? `Since the pool opened on ${day(POOL_LAUNCHED_AT)}` : `Over the last ${days} days, in demo dollars; past fees, not a forecast`;
}

export function PoolsScreen() {
  const provider = useWalletProvider();
  const { address, source } = useWalletAccount();
  const connected = source === "wallet" && Boolean(address);
  const chain = useWalletChain(provider, connected ? address : "");
  const owner = provider && connected && chain === FUND_WALLET_CHAIN.chainId ? address : null;
  const [busy, setBusy] = useState(false);
  const reader = usePool(owner, busy);
  const growth = usePoolYield();
  // The Uniswap v4 pool joins the list once its deployment is pinned.
  const v4 = useV4Pool(V4_POOL_DEPLOYMENT, owner, busy);
  const [selected, setSelected] = useState<"live" | "v4">("live");
  const [more, setMore] = useState(false);
  // The amount typed in the panel, which the pictures beside it follow.
  const [amount, setAmount] = useState("");
  // The strategy chosen in the panel, which the chart beside it draws.
  const [strategy, setStrategy] = useState<StrategyChoice>(DEFAULT_CHOICE);
  // One history for Custom's shape, whichever grid draws it.
  const editing = useShapeEditing(strategy.own, own => setStrategy(previous => ({ ...previous, own })));
  // The range pool, where a position is one's own, once its deployment is pinned.
  const range = useRangePool(RANGE_POOL_DEPLOYMENT, owner, busy);
  const showV4 = V4_POOL_DEPLOYMENT !== null && selected === "v4";
  // Choosing the v4 pool opens its own panel below, with the details.
  const select = (pool: "live" | "v4") => { setSelected(pool); if (pool === "v4") setMore(true); };
  return <ActivityProvider><ShapeEditingProvider value={editing}>
    <div className="grb-page-heading"><div><h1>Pools</h1><p>Provide liquidity to MAG7 with demo dollars; providers receive a share of the fee on every trade. Pick a strategy, enter demo dollars and press one button.</p></div></div>
    <PageGuide />
    {/* The panel comes first, as it shows on a phone; on a wide screen it sits beside the summary. */}
    <div className="grb-detail-layout grb-pools-layout">
      <div className="grb-detail-aside" id="provide"><LiquidityPanel provider={provider} chain={chain} owner={owner} reader={reader} v4={V4_POOL_DEPLOYMENT ? v4 : null} range={RANGE_POOL_DEPLOYMENT ? range : null} onBusy={setBusy} amount={amount} onAmount={setAmount} strategy={strategy} onStrategy={setStrategy} /></div>
      <div className="grb-detail-content"><PoolSummary snapshot={reader.snapshot} v4={V4_POOL_DEPLOYMENT ? v4 : null} range={RANGE_POOL_DEPLOYMENT ? range : null} owner={owner} growth={growth} amount={amount} strategy={strategy} onStrategy={setStrategy} /></div>
    </div>
    <details className="grb-pools-more" open={more} onToggle={event => setMore(event.currentTarget.open)}>
      <summary><span><b>Pool details and more options</b><small>Both pools, the Uniswap v4 pool, figures, activity and how it works</small></span><Icon name="arrow" size={17} /></summary>
      <PoolList snapshot={reader.snapshot} failure={reader.failure} owner={owner} growth={growth} v4={V4_POOL_DEPLOYMENT ? v4 : null} selected={selected} onSelect={select} busy={busy} />
      {showV4 && V4_POOL_DEPLOYMENT ? <div className="grb-detail-layout grb-pools-layout">
        <div className="grb-detail-aside" id="provide-v4"><V4LiquidityPanel deployment={V4_POOL_DEPLOYMENT} provider={provider} chain={chain} owner={owner} reader={v4} onBusy={setBusy} /></div>
        <div className="grb-detail-content">
          <V4PoolOverview deployment={V4_POOL_DEPLOYMENT} reader={v4} />
          <PoolActivitySection pool="v4" />
          <V4PoolGuide />
        </div>
      </div> : <div className="grb-pools-more-body">
        <PoolOverview snapshot={reader.snapshot} failure={reader.failure} retry={reader.retry} growth={growth} />
        <PoolActivitySection />
        <PoolGuide growth={growth.value} />
      </div>}
      {V4_POOL_DEPLOYMENT && <PoolResults />}
      {(V4_POOL_DEPLOYMENT || RANGE_POOL_DEPLOYMENT) && <ClosedMarketRule pools={[
        ...(V4_POOL_DEPLOYMENT ? [{ name: "Uniswap v4 pool held at the NAV", session: v4.snapshot?.pool.session ?? null, sideFees: v4.snapshot?.pool.sideFees ?? null }] : []),
        ...(RANGE_POOL_DEPLOYMENT ? [{ name: "Range pool", session: range.snapshot?.pool.session ?? null, sideFees: range.snapshot?.pool.sideFees ?? null }] : []),
      ]} />}
    </details>
  </ShapeEditingProvider></ActivityProvider>;
}

/** What a provider sees before pressing the button: the figures, where the liquidity sits, how the deposit goes in, and what a NAV move does. */
function PoolSummary({ snapshot, v4, range, owner, growth, amount, strategy, onStrategy }: { snapshot: Snapshot | null; v4: V4Reader | null; range: RangeReader | null; owner: string | null; growth: { value: PoolYield | null; loaded: boolean }; amount: string; strategy: StrategyChoice; onStrategy: (next: StrategyChoice) => void }) {
  const pool = snapshot?.pool ?? null;
  const nav = pool?.nav.navMicros ?? null;
  // While the NAV record is over an hour old the fund refuses it: the pool is valued at its own price.
  const valuedAt = nav ?? (pool && pool.sharesMicros > 0n ? pool.dollarsMicros * ONE / pool.sharesMicros : null);
  const account = snapshot && snapshot.owner === owner ? snapshot.account : null;
  const mine = account && pool ? liquidityPosition(account.lpMicros, pool, nav) : null;
  const dollars = parseUsd(amount);
  const deposit = dollars !== null && dollars > 0n ? Number(dollars) / 1e6 : 1_000;
  return <section className="grb-pools-summary" aria-labelledby="pool-summary-title">
    <h2 id="pool-summary-title">MAG7 / dUSD pool</h2>
    <div className="grb-pools-summary-stats">
      <div><span>Fees per LP token</span><strong>{growth.value ? formatYield(growth.value.growthWad) : growth.loaded ? "—" : <Skeleton width={56} />}</strong><small>{growth.value ? windowLabel(growth.value) : "From the pool’s fees"}</small></div>
      <div><span>In the pool</span><strong>{pool && valuedAt !== null ? formatUsdRounded(poolValueMicros(pool, valuedAt)) : pool ? "—" : <Skeleton width={72} />}</strong><small>{pool && nav === null ? "At the pool’s price: the NAV record is over an hour old" : "MAG7 and demo dollars"}</small></div>
      {owner && <div><span>Your liquidity</span><strong>{!owner ? "—" : !account || !mine ? <Skeleton width={56} /> : account.lpMicros === 0n ? "None yet" : mine.valueMicros !== null ? formatUsdRounded(mine.valueMicros) : `${formatSharesShort(account.lpMicros, 4)} MAG7-LP`}</strong><small>{owner ? "In this wallet" : "Connect wallet"}</small></div>}
    </div>
    {!owner && v4 && <StrategyPicker value={strategy} onChange={onStrategy} range={Boolean(range)} priceUsd={usdOf(range?.snapshot?.pool.priceMicros ?? nav)} />}
    {/* With a wallet connected, Custom's editor is in the panel beside: the chart draws its grid large. */}
    {/* A visitor on Custom already sees the position in the grid above: the same bars are not drawn twice. */}
    {!owner && v4 && strategy.id === "custom" ? null : pool ? <StrategyChart choice={strategy} amountMicros={BigInt(Math.round(deposit * 1e6))} pool={pool} v4={v4?.snapshot?.pool ?? null} deployment={V4_POOL_DEPLOYMENT} range={range?.snapshot?.pool ?? null} draw={Boolean(owner)} />
      : <div className="grb-lq is-loading" aria-busy="true"><Skeleton width="100%" className="grb-lq-skeleton" /></div>}
    <p className="grb-caption">Demo dollars and MAG7 have no value. Every figure here is read from the pools on Base Sepolia.</p>
  </section>;
}

/** Every pool, in one table: a liquidity provider's first choice. Choosing one shows it below. */
function PoolList({ snapshot, failure, owner, growth, v4, selected, onSelect, busy }: {
  snapshot: Snapshot | null; failure: string | null; owner: string | null; growth: { value: PoolYield | null; loaded: boolean }; v4: V4Reader | null;
  selected: "live" | "v4"; onSelect: (pool: "live" | "v4") => void; busy: boolean;
}) {
  const pool = snapshot?.pool ?? null;
  const nav = pool?.nav.navMicros ?? null;
  const account = snapshot && snapshot.owner === owner ? snapshot.account : null;
  const mine = account && pool ? liquidityPosition(account.lpMicros, pool, nav) : null;
  const v4Pool = v4?.snapshot?.pool ?? null;
  const v4Account = v4?.snapshot && v4.snapshot.owner === owner ? v4.snapshot.account : null;
  const v4Mine = v4Pool && v4Account ? v4Position(v4Pool, v4Account) : null;
  // While a deposit or withdrawal is under way, its panel stays on screen.
  const choose = (next: "live" | "v4") => (event: { preventDefault(): void }) => { if (busy) event.preventDefault(); else onSelect(next); };
  const link = (next: "live" | "v4", children: ReactNode, className: string) => <a className={className} href="#provide" aria-disabled={busy || undefined} onClick={choose(next)}>{children}</a>;
  const loading = (width: number, unavailable: boolean) => unavailable ? "—" : <Skeleton width={width} />;
  return <section className="grb-pool-list" aria-labelledby="pool-list-title">
    <h2 id="pool-list-title" className="grb-sr-only">All pools</h2>
    <div className="grb-data-table-scroll"><table className="grb-table">
      <thead><tr><th scope="col">Pool</th><th scope="col">Fee</th><th scope="col">Total value</th><th scope="col">Fees, last 7 days</th><th scope="col">Your liquidity</th><th scope="col"><span className="grb-sr-only">Action</span></th></tr></thead>
      <tbody>
        <tr aria-current={v4 && selected === "live" ? "true" : undefined}>
          <th scope="row">{link("live", <><span className="grb-pair-mark" aria-hidden="true"><i>U</i><i>$</i></span><span><b>MAG7 / dUSD</b><small>Constant product · live</small></span></>, "grb-pool-pair")}</th>
          <td>{FEE_PERCENT}</td>
          <td>{pool ? nav !== null ? formatUsdRounded(poolValueMicros(pool, nav)) : "—" : loading(70, Boolean(failure))}</td>
          <td>{growth.value ? formatYield(growth.value.growthWad) : loading(44, growth.loaded)}</td>
          <td>{!owner ? "—" : !account || !mine ? loading(56, Boolean(failure)) : account.lpMicros === 0n ? "None" : mine.valueMicros !== null ? formatUsdRounded(mine.valueMicros) : `${formatSharesShort(account.lpMicros, 4)} MAG7-LP`}</td>
          <td>{link("live", account && account.lpMicros > 0n ? "Manage" : "Add liquidity", "grb-small-button")}</td>
        </tr>
        {v4 && <tr aria-current={selected === "v4" ? "true" : undefined}>
          <th scope="row">{link("v4", <><span className="grb-pair-mark" aria-hidden="true"><i>U</i><i>$</i></span><span><b>MAG7 / dUSD</b><small>Uniswap v4 · held at the NAV</small></span></>, "grb-pool-pair")}</th>
          <td>{v4Pool?.feePips != null ? formatFeePips(v4Pool.feePips) : "0.30–1.00%"}</td>
          <td>{v4Pool ? v4Pool.nav.answer !== null ? formatUsdRounded(v4ValueMicros(v4Pool, v4Pool.nav.answer)) : "—" : loading(70, Boolean(v4.failure))}</td>
          <td><a className="grb-inline-link" href="#lp-results">See results<span className="grb-sr-only">: its fee changes with the NAV record’s age, so its providers’ result is compared below</span></a></td>
          <td>{!owner ? "—" : !v4Mine ? loading(56, Boolean(v4.failure)) : v4Mine.lp === 0n ? (v4Account?.waiting ? "Waiting" : "None") : v4Mine.valueMicros !== null ? formatUsdRounded(v4Mine.valueMicros) : `${formatSharesShort(v4Mine.lp, 4)} MAG7-V4LP`}</td>
          <td>{link("v4", v4Mine && v4Mine.lp > 0n ? "Manage" : "Add liquidity", "grb-small-button")}</td>
        </tr>}
      </tbody>
    </table></div>
  </section>;
}

function PoolOverview({ snapshot, failure, retry, growth }: { snapshot: Snapshot | null; failure: string | null; retry: () => void; growth: { value: PoolYield | null; failed: boolean; loaded: boolean } }) {
  const { day: activity, pending: activityPending } = useActivityDay();
  const pool = snapshot?.pool ?? null;
  const nav = pool?.nav.navMicros ?? null;
  const tvl = pool && nav !== null ? poolValueMicros(pool, nav) : null;
  const price = pool && pool.sharesMicros > 0n ? pool.dollarsMicros * ONE / pool.sharesMicros : null;
  const market: PoolMarket | null = pool && price !== null ? { block: pool.block, sharesMicros: pool.sharesMicros, dollarsMicros: pool.dollarsMicros, priceMicros: price, navMicros: nav, premiumPpm: nav ? (price - nav) * ONE / nav : null } : null;
  const mix = pool && nav !== null && tvl !== null && tvl > 0n ? { pool, percent: Number(pool.sharesMicros * nav / ONE * 10_000n / tvl) / 100 } : null;
  const wait = (width: number | string) => failure && !pool ? "—" : <Skeleton width={width} />;
  return <section id="pool" className="grb-fund grb-pool" aria-labelledby="pool-title">
    <header className="grb-section-heading"><div><h2 id="pool-title">MAG7 / dUSD, constant product</h2><p>The pool next to the fund where the reserves’ ratio sets the price. Providers receive {FEE_PERCENT} of every trade, in demo dollars.</p></div><span className="grb-badge">Live on Base Sepolia</span></header>
    {failure && !pool && <p className="grb-inline-error" role="status">The pool could not be read right now. <button type="button" className="grb-text-button" onClick={retry}>Try again</button></p>}
    <div className="grb-fund-grid" aria-busy={!pool && !failure}>
      <article><span>Total value locked</span><strong>{tvl !== null ? formatUsdRounded(tvl) : pool ? "—" : wait(96)}</strong><small>{pool ? `${formatSharesShort(pool.sharesMicros, 4)} MAG7 and ${formatUsdRounded(pool.dollarsMicros)} dUSD${nav !== null ? ", MAG7 at the NAV" : ""}` : wait("80%")}</small></article>
      <article><span>Volume{activity ? dayWindow(activity) : ", 24h"}</span><strong>{activity ? formatUsdRounded(activity.poolVolumeMicros) : activityPending ? <Skeleton width={80} /> : "—"}</strong><small>{activity ? `${activity.poolTrades.toLocaleString("en-US")} ${activity.poolTrades === 1 ? "trade" : "trades"}, arbitrage included` : activityPending ? <Skeleton width="70%" /> : "Unavailable"}</small></article>
      <article><span>Fees{activity ? dayWindow(activity) : ", 24h"}</span><strong>{activity ? formatUsdMicros(activity.poolFeesMicros, 2) : activityPending ? <Skeleton width={64} /> : "—"}</strong><small>{FEE_PERCENT} of each trade, kept in the pool for providers</small></article>
      <article><span>Fees per LP token</span><strong>{growth.value ? formatYield(growth.value.growthWad) : growth.loaded ? "—" : <Skeleton width={64} />}</strong><small>{growth.value ? yieldWindow(growth.value) : growth.failed ? "Unavailable right now" : growth.loaded ? "Not enough history yet" : <Skeleton width="75%" />}</small></article>
    </div>
    {mix && <div className="grb-pool-mix">
      <div className="grb-pool-mix-head"><h3>What the pool holds</h3><span>Valued at the NAV</span></div>
      <div className="grb-pool-mix-bar" role="img" aria-label={`MAG7 ${mix.percent.toFixed(1)}%, demo dollars ${(100 - mix.percent).toFixed(1)}% of the pool's value`}><i style={{ width: `${mix.percent}%` }} /><i /></div>
      <div className="grb-pool-mix-legend"><span><i aria-hidden="true" />MAG7 {mix.percent.toFixed(1)}% · {formatSharesShort(mix.pool.sharesMicros, 4)}</span><span><i aria-hidden="true" />dUSD {(100 - mix.percent).toFixed(1)}% · {formatUsdRounded(mix.pool.dollarsMicros)}</span></div>
    </div>}
    {(market || failure) && <PremiumGauge market={market} />}
    <details className="bg-fold bg-fold-inline bg-terms"><summary>Pool terms</summary><dl className="grb-fund-facts">
      <div><dt>Pool price</dt><dd>{price !== null ? `${formatUsdMicros(price, 2)} per MAG7` : "—"}</dd></div>
      <div><dt>NAV per share</dt><dd>{nav !== null ? formatUsdMicros(nav, 4) : pool?.nav.navMicros === null ? "Waiting for the next record" : "—"}</dd></div>
      <div><dt>Value per LP token</dt><dd>{pool && pool.supply > 0n && (nav !== null || price !== null) ? `${formatUsdMicros(lpTokenValueMicros(pool, nav ?? price!), 4)} at the ${nav !== null ? "NAV" : "pool’s price, the NAV record being over an hour old"}` : "—"}</dd></div>
      <div><dt>LP tokens issued</dt><dd>{pool ? `${formatSharesShort(pool.supply, 4)} MAG7-LP` : "—"}</dd></div>
      <div><dt>Pricing</dt><dd>Constant product: the reserves’ ratio sets the price</dd></div>
      <div><dt>Fee</dt><dd>{FEE_PERCENT} of each trade, to providers</dd></div>
      <div><dt>LP token, {growth.value ? windowLabel(growth.value) : "7 days"}</dt><dd>{performance(growth.value, pool !== null && nav === null)}</dd></div>
      <div><dt>Opened</dt><dd>{day(POOL_LAUNCHED_AT)}</dd></div>
      <div><dt>View pool</dt><dd><a className="grb-inline-tx" href={fundExplorer.address(FUND_DEPLOYMENT.pool)} target="_blank" rel="noreferrer">Base Sepolia<Icon name="external" size={12} /><span className="grb-sr-only"> (opens in a new tab)</span></a></dd></div>
    </dl></details>
  </section>;
}

/** How providing liquidity works, with what a NAV move does to a deposit against holding both tokens. */
function PoolGuide({ growth }: { growth: PoolYield | null }) {
  return <details id="how" className="grb-terms bg-fold">
    <summary><h2 id="how-title">How providing liquidity works</h2></summary>
    <p>The pool holds MAG7 and demo dollars. Every trade pays {FEE_PERCENT} into it, and the fee stays in the pool for its providers. Its trading price can differ from the fund’s NAV. Trades that close this gap can affect your returns.</p>
    <dl>
      <div><dt>Deposit</dt><dd>MAG7 and demo dollars at the pool’s ratio. Or demo dollars alone: part is invested at the fund at the NAV, with no fee, and the MAG7 goes in with the rest.</dd></div>
      <div><dt>LP token</dt><dd>MAG7-LP represents your share of the pool and appears in your wallet.</dd></div>
      <div><dt>Withdraw</dt><dd>At any time, for your share of both tokens, rounded down. While the NAV record is under an hour old, you can also have the MAG7 redeemed at the fund at the NAV.</dd></div>
      <div><dt>Price risk</dt><dd>As the NAV moves, arbitrage trades with the pool, so a provider ends with more of whichever token fell. Against simply holding both, that costs a little, and only the fees can make up for it.</dd></div>
      <div><dt>Network</dt><dd>Base Sepolia. Demo dollars and MAG7 have no value, and network fees are paid in test ETH.</dd></div>
    </dl>
    <PriceMove growth={growth} />
  </details>;
}

const MOVES = [-30, -20, -10, -5, 0, 5, 10, 20, 30, 50];

/** A deposit worth $1,000 at the NAV after the NAV moves and arbitrage brings the pool back to it: √r against (1 + r) / 2. */
function PriceMove({ growth }: { growth: PoolYield | null }) {
  const [move, setMove] = useState(10);
  const ratio = 1 + move / 100;
  const held = 1_000 * (1 + ratio) / 2;
  const pooled = 1_000 * Math.sqrt(ratio);
  const pastFees = growth ? 1_000 * Number(growth.growthWad) / 1e18 : null;
  const money = (value: number) => `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const gap = pooled - held;
  return <div className="grb-price-move">
    <div className="grb-price-move-head"><h3>If the NAV moves</h3><p>A deposit worth $1,000 in demo dollars at the NAV, half of it in MAG7, once arbitrage has brought the pool to the new NAV.</p></div>
    <div className="grb-order-presets" role="group" aria-label="NAV move">{MOVES.map(value => <button type="button" key={value} aria-pressed={move === value} onClick={() => setMove(value)}>{value > 0 ? "+" : value < 0 ? "−" : ""}{Math.abs(value)}%</button>)}</div>
    <dl className="grb-facts" aria-live="polite">
      <div><dt>Holding both tokens</dt><dd>{money(held)}</dd></div>
      <div><dt>In the pool, before fees</dt><dd>{money(pooled)}</dd></div>
      <div><dt>Difference</dt><dd className={Math.abs(gap) < 0.005 ? "" : "grb-negative"}>{Math.abs(gap) < 0.005 ? "None" : `−${money(-gap)} (−${(-gap / held * 100).toFixed(2)}%)`}</dd></div>
      <div><dt>Past fees on $1,000</dt><dd>{pastFees === null ? "—" : `+${money(pastFees)} over the fee window above`}</dd></div>
    </dl>
    <p className="grb-caption">An illustration, not a forecast: fees depend on how much trades in the pool, and arbitrage only follows the NAV when the gap is larger than the fee.</p>
  </div>;
}

type Tab = "add" | "remove";
type Mode = "pair" | "dollars";
type StepKey = "approveFund" | "invest" | "approveDollars" | "approveShares" | "add" | "approveV4Shares" | "approveV4Dollars" | "deposit" | "approveRangeShares" | "approveRangeDollars" | "open"
  | "remove" | "cancelV4" | "withdrawV4" | `close${string}` | "redeem";
const sumAmounts = (a: V4Amounts | null, b: V4Amounts | null): V4Amounts | null => !a ? b : !b ? a : { sharesMicros: a.sharesMicros + b.sharesMicros, dollarsMicros: a.dollarsMicros + b.dollarsMicros };
type Done =
  | { tab: "add"; added: LiquidityFill | null; deposited: V4Amounts | null; opened: { id: bigint; amounts: V4Amounts } | null; invested: { dollarsMicros: bigint; sharesMicros: bigint } | null; hashes: string[]; block: number }
  | { tab: "remove"; removed: LiquidityFill | null; withdrawn: V4Amounts | null; closed: V4Amounts | null; redeemed: { sharesMicros: bigint; dollarsMicros: bigint } | null; hashes: string[]; block: number };

function LiquidityPanel({ provider, chain, owner, reader, v4, range, onBusy, amount, onAmount, strategy, onStrategy }: {
  provider: Provider | null; chain: string | null; owner: string | null; reader: Reader; v4: V4Reader | null; range: RangeReader | null; onBusy: (busy: boolean) => void; amount: string; onAmount: (text: string) => void;
  strategy: StrategyChoice; onStrategy: (next: StrategyChoice) => void;
}) {
  const { address } = useWalletAccount();
  const { day: activity } = useActivityDay();
  const { now } = useMarket();

  const [tab, setTab] = useState<Tab>("add");
  // The simple view: demo dollars in with one button, everything out as demo dollars with another.
  const [expert, setExpert] = useState(false);
  const [mode, setMode] = useState<Mode>("dollars");
  // In a pair, the field last typed in; the other follows the pool's ratio.
  const [pair, setPair] = useState<{ anchor: "shares" | "dollars"; text: string }>({ anchor: "dollars", text: "" });
  const dollarsText = amount;
  const setDollarsText = onAmount;
  const [removeText, setRemoveText] = useState("");
  const [receive, setReceive] = useState<"both" | "dollars">("both");
  const [phase, setPhase] = useState<"form" | "working" | "done">("form");
  const [steps, setSteps] = useState<TxStep<StepKey>[]>([]);
  const [failure, setFailure] = useState<{ message: string; hash: string | null } | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [claim, setClaim] = useState<{ state: "wallet" | "chain" | "failed"; message?: string } | null>(null);
  /** MAG7 a deposit bought and could not finish depositing, and whether the constant-product pool took its part. */
  const [carried, setCarried] = useState<{ key: string; sharesMicros: bigint; added: boolean } | null>(null);
  const stepsRef = useRef<HTMLOListElement>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const failureRef = useRef<HTMLParagraphElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const unmounted = useUnmountSignal();
  useEffect(() => { onBusy(phase === "working"); }, [phase, onBusy]);
  useEffect(() => {
    if (phase === "working") stepsRef.current?.focus();
    else if (phase === "done") doneRef.current?.focus();
  }, [phase]);
  useEffect(() => { if (failure) failureRef.current?.focus(); }, [failure]);

  const snapshot = reader.snapshot;
  const pool = snapshot?.pool ?? null;
  const account = snapshot && owner && snapshot.owner === owner ? snapshot.account : null;
  // After a transaction, amounts on screen are from before it until a read at or after its block arrives.
  const fresh = snapshot !== null && snapshot.pool.block >= reader.watermark;
  const nav = pool?.nav.navMicros ?? null;
  const position = account && pool ? liquidityPosition(account.lpMicros, pool, nav) : null;
  // The v4 pool, for a strategy that puts part of the deposit at the NAV and for withdrawing everything.
  const v4Snapshot = v4?.snapshot ?? null;
  const v4Pool = v4Snapshot?.pool ?? null;
  const v4Account = v4Snapshot && owner && v4Snapshot.owner === owner ? v4Snapshot.account : null;
  const v4Fresh = !v4 || (v4Snapshot !== null && v4Snapshot.pool.block >= v4.watermark);
  const v4Mine = v4Pool && v4Account ? v4Position(v4Pool, v4Account) : null;

  // Adding both tokens: the typed amount and its partner at the pool's ratio.
  const anchorAmount = pair.anchor === "shares" ? parseShares(pair.text) : parseUsd(pair.text);
  const partner = pool && anchorAmount !== null ? (pair.anchor === "shares" ? pairedDollars(anchorAmount, pool) : pairedShares(anchorAmount, pool)) : null;
  const sharesDesired = pair.anchor === "shares" ? anchorAmount : partner;
  const dollarsDesired = pair.anchor === "dollars" ? anchorAmount : partner;
  const pairQuote = pool && sharesDesired !== null && dollarsDesired !== null ? quoteAddLiquidity(sharesDesired, dollarsDesired, pool) : null;
  // Adding demo dollars alone: invested in part at the fund, the rest deposited with the MAG7.
  const dollarsOnly = parseUsd(dollarsText);
  const split = pool && dollarsOnly !== null ? splitDollarsOnly(dollarsOnly, nav, pool) : null;
  const splitQuote = pool && split ? quoteAddLiquidity(split.sharesMicros, split.dollarsMicros, pool) : null;
  const smallest = pool ? minimumDollarsOnly(nav, pool) : null;
  // The range pool, for a position of one's own and for withdrawing everything.
  const rangeSnapshot = range?.snapshot ?? null;
  const rangePool = rangeSnapshot?.pool ?? null;
  const rangeAccount = rangeSnapshot && owner && rangeSnapshot.owner === owner ? rangeSnapshot.account : null;
  const rangeFresh = !range || (rangeSnapshot !== null && rangeSnapshot.pool.block >= range.watermark);
  const own = range && RANGE_POOL_DEPLOYMENT ? ownRangeOf(strategy) : null;
  const rangePlan = own ? planRange(dollarsOnly ?? 0n, nav, ownSides(own), ownAboveShare(own)) : null;
  // A strategy with part at the NAV: one investment, then each pool's part.
  const percent = v4 && V4_POOL_DEPLOYMENT && !own ? strategyPercent(strategy) : 0;
  const mixed = percent > 0;
  const strategyPlan = mixed && pool ? planStrategy(dollarsOnly ?? 0n, percent, nav, pool, v4Pool) : null;
  const planQuote = strategyPlan?.constantProduct && pool ? quoteAddLiquidity(strategyPlan.constantProduct.sharesMicros, strategyPlan.constantProduct.dollarsMicros, pool) : null;
  // The MAG7 an unfinished attempt at this same deposit bought is still in the wallet: trying again
  // deposits it instead of buying more, with only the demo dollars still to go in.
  const planKey = `${owner}:${JSON.stringify(own ?? strategy.id)}:${dollarsOnly ?? ""}`;
  const carriedShares = !carried ? 0n : carried.added && strategyPlan ? allocateShares(strategyPlan, carried.sharesMicros).v4 : carried.sharesMicros;
  const reuse = carried && carried.key === planKey && account && account.sharesMicros >= carriedShares ? carried : null;
  const dollarsNeeded = !reuse ? dollarsOnly
    : rangePlan ? rangePlan.dollarsMicros
    : strategyPlan ? (reuse.added ? 0n : strategyPlan.constantProduct?.dollarsMicros ?? 0n) + (strategyPlan.v4?.dollarsMicros ?? 0n)
    : dollarsOnly;
  const rangeNavGap = rangePool && rangePool.navMicros ? Number(rangePool.priceMicros - rangePool.navMicros) / Number(rangePool.navMicros) : null;
  const rangeProblem = !own || !account || !pool ? null
    : drawingProblem(own)
    ?? (!fresh || !rangeFresh ? "Updating your balances…"
    : !rangePool || !rangeAccount ? "Reading the range pool on Base Sepolia…"
    : rangePool.navMicros === null ? rangePool.navReason ?? "The range pool cannot use the NAV right now."
    : dollarsOnly === null || dollarsOnly === 0n ? "Enter an amount in demo dollars."
    : (dollarsNeeded ?? 0n) > account.dollarsMicros ? "That is more than your demo dollars."
    : !rangePlan ? "That amount is too small: the part bought at the NAV must come to at least $10."
    : rangeNavGap !== null && Math.abs(rangeNavGap) > 0.0095 ? "The range pool’s price is more than 1% from the NAV right now. The keeper brings it back within five minutes."
    : null);
  const rangeConfirmations = !rangePlan || !account || !rangeAccount ? 0
    : (rangePlan.investMicros > 0n ? (reuse ? 0 : Number(account.fundAllowanceMicros < rangePlan.investMicros) + 1) + Number(rangeAccount.assetAllowanceMicros < rangePlan.sharesMicros * 101n / 100n) : 0)
      + (rangePlan.dollarsMicros > 0n ? Number(rangeAccount.dollarAllowanceMicros < rangePlan.dollarsMicros) : 0) + 1;
  const strategyProblem = !mixed || !account || !pool ? null
    : !fresh || !v4Fresh ? "Updating your balances…"
    : !v4Pool || !v4Account ? "Reading the v4 pool on Base Sepolia…"
    : nav === null ? "Deposits of demo dollars alone reopen with the next NAV record."
    : dollarsOnly === null || dollarsOnly === 0n ? "Enter an amount in demo dollars."
    : (dollarsNeeded ?? 0n) > account.dollarsMicros ? "That is more than your demo dollars."
    : !strategyPlan ? "That amount is too small: the part bought at the NAV must come to at least $10."
    : strategyPlan.constantProduct && !planQuote ? "That amount is too small for the constant-product pool."
    : null;
  const strategyConfirmations = !strategyPlan || !account || !v4Account ? 0
    : (reuse ? 0 : Number(account.fundAllowanceMicros < strategyPlan.investMicros) + 1)
      + (strategyPlan.constantProduct && !reuse?.added ? Number(account.poolDollarAllowanceMicros < strategyPlan.constantProduct.dollarsMicros) + Number(account.poolShareAllowanceMicros < strategyPlan.constantProduct.sharesMicros * 101n / 100n) + 1 : 0)
      + (strategyPlan.v4 ? Number(v4Account.dollarAllowanceMicros < strategyPlan.v4.dollarsMicros) + Number(v4Account.assetAllowanceMicros < strategyPlan.v4.sharesMicros * 101n / 100n) + 1 : 0);
  // Withdrawing: LP tokens, and what they pay now.
  const lpAmount = parseShares(removeText);
  const removal = pool && lpAmount !== null ? quoteRemoveLiquidity(lpAmount, pool) : null;

  const quote = tab === "add" ? (mode === "pair" ? pairQuote : splitQuote) : null;
  const problem = !account || !pool ? null
    : !fresh ? "Updating your balances…"
    : tab === "add" && (pool.supply === 0n || pool.sharesMicros === 0n) ? "The pool is empty right now."
    : tab === "add" && mode === "pair" ? (
      anchorAmount === null || anchorAmount === 0n ? "Enter an amount of MAG7 or demo dollars."
      : sharesDesired !== null && sharesDesired > account.sharesMicros ? (account.sharesMicros === 0n ? "This wallet holds no MAG7. Deposit demo dollars alone, or buy MAG7 first." : "That needs more MAG7 than this wallet holds.")
      : dollarsDesired !== null && dollarsDesired > account.dollarsMicros ? "That needs more demo dollars than this wallet holds."
      : !pairQuote ? "That amount is too small for the pool." : null)
    : tab === "add" ? (
      nav === null ? "Deposits of demo dollars alone reopen with the next NAV record."
      : dollarsOnly === null || dollarsOnly === 0n ? "Enter an amount in demo dollars."
      : dollarsOnly > account.dollarsMicros ? "That is more than your demo dollars."
      : !split || !splitQuote ? `The smallest deposit of demo dollars alone is ${smallest !== null ? usd(smallest) : "$20"}.` : null)
    : account.lpMicros === 0n ? "This wallet has no liquidity in the pool."
    : lpAmount === null || lpAmount === 0n ? "Choose how much to withdraw."
    : lpAmount > account.lpMicros ? "That is more than your LP tokens."
    : !removal ? "That amount is too small to withdraw."
    : receive === "dollars" && nav === null ? "Redeeming at the NAV reopens with the next NAV record. Take MAG7 and demo dollars instead."
    : null;

  const needs = !account ? null : {
    fund: mode === "dollars" && split ? account.fundAllowanceMicros < split.investMicros : false,
    dollars: tab === "add" ? (mode === "pair" ? pairQuote !== null && account.poolDollarAllowanceMicros < pairQuote.dollarsMicros : split !== null && account.poolDollarAllowanceMicros < split.dollarsMicros) : false,
    // A dollars-only deposit's MAG7 is known once invested; allow 1% for a NAV record in between.
    shares: tab === "add" ? (mode === "pair" ? pairQuote !== null && account.poolShareAllowanceMicros < pairQuote.sharesMicros : split !== null && account.poolShareAllowanceMicros < split.sharesMicros * 101n / 100n) : false,
  };
  const confirmations = !needs ? 0 : tab === "add"
    ? (mode === "dollars" ? 2 + Number(needs.fund) : 1) + Number(needs.dollars) + Number(needs.shares)
    : receive === "dollars" ? 2 : 1;
  const after = account && pool && quote ? { lp: account.lpMicros + quote.liquidity, supply: pool.supply + quote.liquidity } : null;

  function choose(next: Tab) { setTab(next); setFailure(null); if (phase === "done") setPhase("form"); }
  function maxPair() {
    if (!account || !pool) return;
    const needed = pairedDollars(account.sharesMicros, pool);
    setPair(needed !== null && needed <= account.dollarsMicros ? { anchor: "shares", text: plain(account.sharesMicros) } : { anchor: "dollars", text: plain(account.dollarsMicros) });
    setFailure(null);
  }

  async function claimDollars() {
    if (!provider || !account) return;
    setClaim({ state: "wallet" });
    try {
      const hash = await sendFromWallet(provider, address, fundCalls.claim());
      setClaim({ state: "chain" });
      const receipt = await waitForFundReceipt(hash);
      if (receipt.status !== "success") throw new Error("The claim failed on Base Sepolia.");
      reader.raise(receipt.block);
      setClaim(null);
      window.dispatchEvent(new CustomEvent(DEMO_ORDER_EVENT, { detail: { block: receipt.block } }));
    } catch (error) { setClaim({ state: "failed", message: fundErrorMessage(error) }); }
  }

  /** Runs the form; with `all`, withdraws every LP token and has the MAG7 redeemed at the NAV. */
  async function run(all = false, closing: RangePosition | null = null) {
    const action: Tab = all || closing ? "remove" : tab;
    const take = all ? "dollars" : receive;
    const amount = all && account ? account.lpMicros : lpAmount;
    const out = all && account && pool ? quoteRemoveLiquidity(account.lpMicros, pool) : removal;
    // Withdrawing everything takes the v4 pool's liquidity too, claimed LP tokens included.
    const v4Lp = all && v4Mine ? v4Mine.lp : 0n;
    const v4Out = v4Lp > 0n && v4Pool ? v4WithdrawEstimate(v4Lp, v4Pool) : null;
    // A deposit still waiting for the next NAV record comes back by cancelling it.
    const v4Waiting = all ? v4Account?.waiting ?? null : null;
    // Withdrawing everything closes every position of one's own too; Close closes one.
    const toClose = closing ? [closing] : all ? rangeAccount?.positions ?? [] : [];
    const rangeRun = !all && !closing && tab === "add" && Boolean(own) && !expert;
    const strategyRun = !all && !closing && tab === "add" && mixed && !expert;
    const blocked = closing ? (!rangeFresh ? "Updating your balances…" : null)
      : !all ? (rangeRun ? rangeProblem : strategyRun ? strategyProblem : problem)
      : !fresh || !v4Fresh || !rangeFresh ? "Updating your balances…"
      : !out && !v4Out && !v4Waiting && !toClose.length ? "That amount is too small to withdraw."
      : nav === null ? "Redeeming at the NAV reopens with the next NAV record. Use More options to take MAG7 and demo dollars instead."
      : null;
    if ((all || closing) && blocked) { setFailure({ message: blocked, hash: null }); return; }
    if (!provider || !account || !pool || blocked || !needs) return;
    const from = address;
    const state = pool;
    const wallet = account;
    const progress: PlanProgress = { block: Math.max(reader.watermark, state.block), hashes: [], lastHash: null };
    // What each step left behind, read from its receipt.
    const result: { invested: { dollarsMicros: bigint; sharesMicros: bigint } | null; added: LiquidityFill | null; deposited: V4Amounts | null; removed: LiquidityFill | null; withdrawn: V4Amounts | null; cancelled: V4Amounts | null; closed: V4Amounts | null; opened: { id: bigint; amounts: V4Amounts } | null; redeemed: { sharesMicros: bigint; dollarsMicros: bigint } | null } = { invested: null, added: null, deposited: null, removed: null, withdrawn: null, cancelled: null, closed: null, opened: null, redeemed: null };
    const plan: PlanStep<StepKey>[] = [];
    const addStep = (shares: () => bigint, dollars: bigint, minimums: () => { shares: bigint; dollars: bigint }) => plan.push({
      key: "add", label: "Add liquidity", approval: false,
      request: async () => { const least = minimums(); return liquidityCalls.add(shares(), dollars, least.shares, least.dollars, await orderDeadline()); },
      read: receipt => { const fill = liquidityFill(receipt); if (fill?.side !== "add") throw new Error("The deposit did not go through on Base Sepolia."); result.added = fill; },
    });
    if (rangeRun && rangePlan && rangeAccount && rangePool && own && RANGE_POOL_DEPLOYMENT) {
      const parts = rangePlan, deployment = RANGE_POOL_DEPLOYMENT, mineRange = rangeAccount, calls = rangeCalls(deployment), shape = own, carry = reuse;
      // The position opens only near the price the provider saw when they pressed the button: the hook
      // refuses it outside these limits, and Pools reads the price again just before the wallet opens.
      const seenTick = rangePool.tick;
      const limits = openLimits(seenTick);
      if (parts.investMicros > 0n && !carry) {
        if (wallet.fundAllowanceMicros < parts.investMicros) plan.push({ key: "approveFund", label: "Approve demo dollars for the fund", approval: true, request: async () => fundCalls.approve(parts.investMicros) });
        plan.push({
          key: "invest", label: "Invest at the NAV", approval: false,
          request: async () => fundCalls.invest(parts.investMicros, withSlippage(parts.sharesMicros)),
          read: receipt => {
            const fill = fundFill(receipt);
            if (fill?.side !== "invest") throw new Error("The investment did not go through on Base Sepolia.");
            result.invested = { dollarsMicros: fill.dollarsMicros, sharesMicros: fill.sharesMicros };
          },
        });
      }
      const shares = () => result.invested?.sharesMicros ?? carry?.sharesMicros ?? 0n;
      if (parts.dollarsMicros > 0n && mineRange.dollarAllowanceMicros < parts.dollarsMicros) plan.push({ key: "approveRangeDollars", label: "Approve demo dollars for your position", approval: true, request: async () => calls.approveDollars(parts.dollarsMicros) });
      if (parts.investMicros > 0n) plan.push({ key: "approveRangeShares", label: "Approve MAG7 for your position", approval: true, request: async () => mineRange.assetAllowanceMicros >= shares() ? null : calls.approveShares(shares()) });
      const binTicks = binTicksFor(shape.rangePercent, shape.bins);
      // A preset is spread by the hook's own rule; a drawing sends the weight of every bin.
      const layout = ownBins(shape), preset = shape.shape === "drawn" ? null : shape.shape;
      plan.push({
        key: "open", label: preset ? `Open your ${SHAPE_LABELS[preset]} position` : "Open the position you drew", approval: false,
        request: async (progress) => {
          await assertRangePriceNear(deployment, seenTick, { minBlock: progress.block });
          const amounts = { sharesMicros: shares(), dollarsMicros: parts.dollarsMicros }, deadline = await orderDeadline();
          return preset
            ? calls.open(preset, binTicks, layout.binsBelow, layout.binsAbove, amounts, deadline, limits)
            : calls.openCustom(binTicks, layout.binsBelow, layout.binsAbove, layout.weights, amounts, deadline, limits);
        },
        read: receipt => { const fill = rangeFill(receipt, deployment, from); if (!fill.opened) throw new Error("The position did not open on Base Sepolia."); result.opened = fill.opened; },
      });
    } else if (strategyRun && strategyPlan && v4Account && V4_POOL_DEPLOYMENT) {
      const parts = strategyPlan, hook = V4_POOL_DEPLOYMENT, pegged = v4Account, calls = v4Calls(hook), carry = reuse;
      if (!carry) {
        if (wallet.fundAllowanceMicros < parts.investMicros) plan.push({ key: "approveFund", label: "Approve demo dollars for the fund", approval: true, request: async () => fundCalls.approve(parts.investMicros) });
        plan.push({
          key: "invest", label: "Invest at the NAV", approval: false,
          request: async () => fundCalls.invest(parts.investMicros, withSlippage(parts.sharesMicros)),
          read: receipt => {
            const fill = fundFill(receipt);
            if (fill?.side !== "invest") throw new Error("The investment did not go through on Base Sepolia.");
            result.invested = { dollarsMicros: fill.dollarsMicros, sharesMicros: fill.sharesMicros };
          },
        });
      }
      // The MAG7 bought, now or by the unfinished attempt, shared between the pools as each part invested.
      const shares = () => allocateShares(parts, result.invested?.sharesMicros ?? carry?.sharesMicros ?? parts.sharesMicros);
      if (parts.constantProduct && !carry?.added) {
        const cp = parts.constantProduct;
        if (wallet.poolDollarAllowanceMicros < cp.dollarsMicros) plan.push({ key: "approveDollars", label: "Approve demo dollars for the constant-product pool", approval: true, request: async () => poolCalls.approveDollars(cp.dollarsMicros) });
        plan.push({ key: "approveShares", label: "Approve MAG7 for the constant-product pool", approval: true, request: async () => wallet.poolShareAllowanceMicros >= shares().constantProduct ? null : poolCalls.approveShares(shares().constantProduct) });
        addStep(() => shares().constantProduct, cp.dollarsMicros, () => {
          const expected = quoteAddLiquidity(shares().constantProduct, cp.dollarsMicros, state);
          return { shares: withSlippage(expected?.sharesMicros ?? 0n), dollars: withSlippage(expected?.dollarsMicros ?? 0n) };
        });
      }
      if (parts.v4) {
        const part = parts.v4;
        if (pegged.dollarAllowanceMicros < part.dollarsMicros) plan.push({ key: "approveV4Dollars", label: "Approve demo dollars for the v4 pool", approval: true, request: async () => calls.approveDollars(part.dollarsMicros) });
        plan.push({ key: "approveV4Shares", label: "Approve MAG7 for the v4 pool", approval: true, request: async () => pegged.assetAllowanceMicros >= shares().v4 ? null : calls.approveShares(shares().v4) });
        plan.push({
          key: "deposit", label: "Deposit in the v4 pool at the NAV", approval: false,
          request: async () => calls.deposit({ sharesMicros: shares().v4, dollarsMicros: part.dollarsMicros }, await orderDeadline()),
          read: receipt => { const fill = v4Fill(receipt, hook, from); if (!fill.deposited && fill.mintedLpMicros === 0n) throw new Error("The deposit did not go through on Base Sepolia."); result.deposited = fill.deposited ?? { sharesMicros: shares().v4, dollarsMicros: part.dollarsMicros }; },
        });
      }
    } else if (action === "add" && mode === "pair" && pairQuote) {
      const fixed = pairQuote;
      if (needs.shares) plan.push({ key: "approveShares", label: "Approve MAG7 for the pool", approval: true, request: async () => poolCalls.approveShares(fixed.sharesMicros) });
      if (needs.dollars) plan.push({ key: "approveDollars", label: "Approve demo dollars for the pool", approval: true, request: async () => poolCalls.approveDollars(fixed.dollarsMicros) });
      addStep(() => fixed.sharesMicros, fixed.dollarsMicros, () => ({ shares: withSlippage(fixed.sharesMicros), dollars: withSlippage(fixed.dollarsMicros) }));
    } else if (action === "add" && split) {
      const parts = split;
      if (needs.fund) plan.push({ key: "approveFund", label: "Approve demo dollars for the fund", approval: true, request: async () => fundCalls.approve(parts.investMicros) });
      plan.push({
        key: "invest", label: "Invest at the NAV", approval: false,
        request: async () => fundCalls.invest(parts.investMicros, withSlippage(parts.sharesMicros)),
        read: receipt => {
          const fill = fundFill(receipt);
          if (fill?.side !== "invest") throw new Error("The investment did not go through on Base Sepolia.");
          result.invested = { dollarsMicros: fill.dollarsMicros, sharesMicros: fill.sharesMicros };
        },
      });
      // The MAG7 the investment bought: known once it is mined, the estimate until then.
      const received = () => result.invested?.sharesMicros ?? parts.sharesMicros;
      if (needs.dollars) plan.push({ key: "approveDollars", label: "Approve demo dollars for the pool", approval: true, request: async () => poolCalls.approveDollars(parts.dollarsMicros) });
      // The NAV can move between the quote and the investment: whether MAG7 needs approving is
      // known only once it is mined, so this step is always planned and skipped when not needed.
      plan.push({ key: "approveShares", label: "Approve MAG7 for the pool", approval: true, request: async () => wallet.poolShareAllowanceMicros >= received() ? null : poolCalls.approveShares(received()) });
      addStep(received, parts.dollarsMicros, () => {
        const expected = quoteAddLiquidity(received(), parts.dollarsMicros, state);
        return { shares: withSlippage(expected?.sharesMicros ?? 0n), dollars: withSlippage(expected?.dollarsMicros ?? 0n) };
      });
    } else if (action === "remove" && ((out && amount !== null) || v4Out || v4Waiting || toClose.length)) {
      const navAtForm = nav;
      if (!closing && out && amount !== null && amount > 0n) plan.push({
        key: "remove", label: "Withdraw liquidity", approval: false,
        request: async () => liquidityCalls.remove(amount, withSlippage(out.sharesMicros), withSlippage(out.dollarsMicros), await orderDeadline()),
        read: receipt => { const fill = liquidityFill(receipt); if (fill?.side !== "remove") throw new Error("The withdrawal did not go through on Base Sepolia."); result.removed = fill; },
      });
      if (toClose.length && RANGE_POOL_DEPLOYMENT) {
        const deployment = RANGE_POOL_DEPLOYMENT;
        for (const position of toClose) plan.push({
          key: `close${position.id}`, label: `Close your position #${position.id}`, approval: false,
          request: async () => rangeCalls(deployment).close(position.id, { sharesMicros: withSlippage(position.amounts.sharesMicros), dollarsMicros: withSlippage(position.amounts.dollarsMicros) }, await orderDeadline()),
          read: receipt => {
            const fill = rangeFill(receipt, deployment, from);
            if (!fill.closed) throw new Error("The position did not close on Base Sepolia.");
            result.closed = sumAmounts(result.closed, fill.closed.amounts);
          },
        });
      }
      if (v4Waiting && V4_POOL_DEPLOYMENT) {
        const hook = V4_POOL_DEPLOYMENT;
        plan.push({
          key: "cancelV4", label: "Cancel the waiting v4 deposit", approval: false,
          request: async () => v4Calls(hook).cancelDeposit(),
          read: receipt => { const fill = v4Fill(receipt, hook, from); if (!fill.cancelled) throw new Error("The cancellation did not go through on Base Sepolia."); result.cancelled = fill.cancelled; },
        });
      }
      if (v4Out && V4_POOL_DEPLOYMENT) {
        const hook = V4_POOL_DEPLOYMENT, lp = v4Lp, minima = { sharesMicros: withSlippage(v4Out.sharesMicros), dollarsMicros: withSlippage(v4Out.dollarsMicros) };
        plan.push({
          key: "withdrawV4", label: "Withdraw from the v4 pool", approval: false,
          request: async () => v4Calls(hook).withdraw(lp, minima, await orderDeadline()),
          read: receipt => { const fill = v4Fill(receipt, hook, from); if (!fill.withdrawn) throw new Error("The withdrawal did not go through on Base Sepolia."); result.withdrawn = fill.withdrawn; },
        });
      }
      if (take === "dollars" && navAtForm !== null && !closing) plan.push({
        key: "redeem", label: "Redeem MAG7 at the NAV", approval: false,
        request: async () => {
          const shares = (result.removed?.sharesMicros ?? 0n) + (result.withdrawn?.sharesMicros ?? 0n) + (result.cancelled?.sharesMicros ?? 0n) + (result.closed?.sharesMicros ?? 0n);
          return shares === 0n ? null : fundCalls.redeem(shares, withSlippage(dollarsFor(shares, navAtForm)));
        },
        read: receipt => {
          const fill = fundFill(receipt);
          if (fill?.side !== "redeem") throw new Error("The redemption did not go through on Base Sepolia.");
          result.redeemed = { sharesMicros: fill.sharesMicros, dollarsMicros: fill.dollarsMicros };
        },
      });
    }
    if (plan.length === 0) return;
    const mark = (key: StepKey, next: StepState, hash?: string) => setSteps(current => current.map(step => step.key === key ? { ...step, state: next, hash: hash ?? step.hash } : step));
    setSteps(plan.map(step => ({ key: step.key, label: step.label, state: "idle" })));
    setPhase("working"); setFailure(null);
    try {
      await runPlan(plan, { provider, from, progress, mark, signal: unmounted() });
      const { hashes, block } = progress;
      const finished: Done | null = result.added || result.deposited || result.opened ? { tab: "add", added: result.added, deposited: result.deposited, opened: result.opened, invested: result.invested, hashes, block }
        : result.removed || result.withdrawn || result.cancelled || result.closed ? { tab: "remove", removed: result.removed, withdrawn: sumAmounts(result.withdrawn, result.cancelled), closed: result.closed, redeemed: result.redeemed, hashes, block } : null;
      if (!finished) throw new Error("The transaction did not go through on Base Sepolia.");
      setDone(finished);
      setCarried(null);
      setPhase("done");
      if (action === "add") { setPair(current => ({ ...current, text: "" })); setDollarsText(""); } else setRemoveText("");
    } catch (error) {
      // An earlier step may have gone through: say what is in the wallet now. The MAG7 a strategy or a
      // position bought is kept, so that trying the same deposit again deposits it rather than buying more.
      const bought = rangeRun || strategyRun ? result.invested?.sharesMicros ?? reuse?.sharesMicros ?? null : null;
      const added = Boolean(result.added || reuse?.added);
      const unfinished = bought !== null && (rangeRun ? !result.opened : !result.deposited);
      if (unfinished) setCarried({ key: planKey, sharesMicros: bought, added });
      const out = [result.removed, result.withdrawn, result.cancelled, result.closed];
      const partial = unfinished ? (rangeRun ? `${mag7(bought)} bought at the NAV are in your wallet. Try again to open the position with them: it will not buy more. `
          : added ? `The constant-product pool's part is deposited; the v4 pool's part of the ${mag7(bought)} bought at the NAV is in your wallet. Try again to deposit it: it will not buy more. `
          : `${mag7(bought)} bought at the NAV are in your wallet. Try again to deposit them: it will not buy more. `)
        : result.invested && !result.added ? `Your investment went through: ${mag7(result.invested.sharesMicros)} are in your wallet, ready to deposit with demo dollars. `
        : out.some(Boolean) && !result.redeemed && take === "dollars" ? `Your liquidity was withdrawn: ${mag7(out.reduce((sum, part) => sum + (part?.sharesMicros ?? 0n), 0n))} and ${usd(out.reduce((sum, part) => sum + (part?.dollarsMicros ?? 0n), 0n))} are in your wallet. You can redeem the MAG7 on the MAG7 page. `
        : "";
      // In the words of the contract the failed step called.
      const step = progress.step ?? "";
      const reason = /^(approveRange|open|close)/.test(step) ? rangeErrorMessage(error) : /^(approveV4|deposit|cancelV4|withdrawV4)/.test(step) ? v4ErrorMessage(error) : liquidityErrorMessage(error);
      setFailure({ message: `${partial}${reason}`, hash: progress.lastHash });
      // A price that moved is read again now, so trying again is quoted at the new one.
      if (error instanceof RangePriceMoved) range?.retry();
      // So that trying again does not repeat the step that went through: the bought MAG7 waits in the
      // pair form, and a withdrawal that came out is not withdrawn again.
      if (result.invested && !result.added && !result.deposited && !strategyRun && !rangeRun) { setExpert(true); setMode("pair"); setPair({ anchor: "shares", text: plain(result.invested.sharesMicros) }); setDollarsText(""); }
      if (result.removed || result.withdrawn || result.cancelled || result.closed) setRemoveText("");
      setPhase("form");
    } finally {
      reader.raise(progress.block);
      if (progress.block > state.block) window.dispatchEvent(new CustomEvent(DEMO_ORDER_EVENT, { detail: { block: progress.block } }));
    }
  }

  const head = <div className="grb-order-heading"><h2 id="provide-title" ref={headingRef} tabIndex={-1}>{phase === "done" ? (done?.tab === "remove" ? "Liquidity withdrawn" : "Liquidity added") : phase === "working" ? "Confirm in your wallet" : "Provide liquidity"}</h2><Icon name="pool" /></div>;
  const tabs = <div className="grb-segmented grb-pay-with" role="group" aria-label="Liquidity action">
    <button type="button" aria-pressed={tab === "add"} onClick={() => choose("add")}>Add</button>
    <button type="button" aria-pressed={tab === "remove"} onClick={() => choose("remove")}>Withdraw</button>
  </div>;
  const shell = (body: ReactNode) => <aside className="grb-order-panel grb-liquidity-panel" aria-labelledby="provide-title">{head}{body}</aside>;

  const gate = <WalletGate provider={provider} chain={chain} purpose="Provide liquidity" />;
  if (!provider || !owner) return shell(gate);
  if (!account || !pool) return shell(reader.failure && !account
    ? <div className="grb-inline-error" role="alert">{reader.failure} <button type="button" className="grb-text-button" onClick={reader.retry}>Try again</button></div>
    : <p className="grb-caption" role="status">Reading your wallet on Base Sepolia…</p>);

  if (phase === "working") return shell(<TxSteps steps={steps} listRef={stepsRef} />);

  if (phase === "done" && done) {
    const share = done.tab === "add" && done.added && pool.supply > 0n ? account.lpMicros * ONE / pool.supply : null;
    const received = done.tab === "add" ? done.added?.lpMicros ?? null : done.removed?.lpMicros ?? null;
    const atNav = (amounts: V4Amounts | null) => amounts ? amounts.dollarsMicros + (nav !== null ? dollarsFor(amounts.sharesMicros, nav) : 0n) : 0n;
    return shell(<div ref={doneRef} tabIndex={-1} className="grb-order-review grb-liquidity-done" role="status">
      {received !== null ? <><span>{done.tab === "add" ? "You received" : "You returned"}</span>
        <strong>{formatShares(received)}</strong><span>MAG7-LP</span></>
        : <><span>{done.tab === "add" ? done.opened ? `Position #${done.opened.id} opened` : "Deposited in the v4 pool" : done.closed && !done.withdrawn ? "Position closed" : "Withdrawn"}</span><strong>{usd(atNav(done.tab === "add" ? done.opened?.amounts ?? done.deposited : sumAmounts(done.closed, done.withdrawn)))}</strong><span>at the NAV</span></>}
      <dl className="grb-facts">
        {done.tab === "add" ? <>
          {done.invested && <div><dt>Invested at the NAV</dt><dd>{usd(done.invested.dollarsMicros)} for {mag7(done.invested.sharesMicros)}</dd></div>}
          {done.added && <div><dt>{done.deposited ? "Constant-product pool" : "Deposited"}</dt><dd>{mag7(done.added.sharesMicros)} and {usd(done.added.dollarsMicros)}</dd></div>}
          {done.added && <div><dt>Your share of the pool</dt><dd>{fresh && pool.block >= done.block && share !== null ? formatSharePpm(share, account.lpMicros > 0n) : "Updating…"}</dd></div>}
          {done.deposited && <div><dt>v4 pool at the NAV</dt><dd>{mag7(done.deposited.sharesMicros)} and {usd(done.deposited.dollarsMicros)}; LP tokens at the next NAV record</dd></div>}
          {done.opened && <div><dt>Your position</dt><dd>{mag7(done.opened.amounts.sharesMicros)} above the price and {usd(done.opened.amounts.dollarsMicros)} below it</dd></div>}
        </> : <>
          {done.removed && <div><dt>{done.withdrawn ? "Constant-product pool" : "Withdrawn"}</dt><dd>{mag7(done.removed.sharesMicros)} and {usd(done.removed.dollarsMicros)}</dd></div>}
          {done.withdrawn && <div><dt>v4 pool</dt><dd>{mag7(done.withdrawn.sharesMicros)} and {usd(done.withdrawn.dollarsMicros)}</dd></div>}
          {done.closed && <div><dt>Your own positions, fees included</dt><dd>{mag7(done.closed.sharesMicros)} and {usd(done.closed.dollarsMicros)}</dd></div>}
          {done.redeemed && <div><dt>Redeemed at the NAV</dt><dd>{mag7(done.redeemed.sharesMicros)} for {usd(done.redeemed.dollarsMicros)}</dd></div>}
          <div><dt>Now in your wallet</dt><dd>{fresh && pool.block >= done.block ? `${mag7(account.sharesMicros)} · ${usd(account.dollarsMicros)}` : "Updating…"}</dd></div>
        </>}
        <div><dt>{done.hashes.length === 1 ? "Transaction" : "Transactions"}</dt><dd className="grb-liquidity-hashes">{done.hashes.map((hash, index) => <TxLink key={hash} hash={hash}>{done.hashes.length === 1 ? "Basescan" : `Step ${index + 1}`}</TxLink>)}</dd></div>
      </dl>
      <Link prefetch={false} className="grb-button" href="/portfolio">View portfolio <Icon name="arrow" size={16} /></Link>
      <button type="button" className="grb-text-button" onClick={() => { setDone(null); setPhase("form"); if (!expert) { setTab("add"); setReceive("both"); } requestAnimationFrame(() => headingRef.current?.focus()); }}>Done</button>
    </div>);
  }

  const claimable = account.nextClaimAt * 1000 <= now;
  const feeShare = activity && position && pool.supply > 0n ? activity.poolFeesMicros * account.lpMicros / pool.supply : null;
  const claimRow = <div className="grb-wallet-claim">{claim?.state === "wallet" ? <span role="status">Confirm in your wallet…</span>
    : claim?.state === "chain" ? <span role="status">Sending demo dollars on Base Sepolia…</span>
    : claimable ? <button type="button" className="bg-ord-chip" disabled={!fresh} onClick={() => void claimDollars()}>+ {formatUsdRounded(FUND_CLAIM_MICROS)} dUSD<span className="grb-sr-only"> demo dollars</span></button>
    : <span>More demo dollars in {waitLabel(account.nextClaimAt, now)}</span>}
    {claim?.state === "failed" && <p className="grb-inline-error" role="alert">{claim.message}</p>}</div>;
  const v4Block = !expert && v4Mine && (v4Mine.lp > 0n || v4Account?.waiting) ? <div className="grb-liquidity-position">
    <span>In the v4 pool at the NAV</span>
    <strong>{v4Mine.lp > 0n ? v4Mine.valueMicros !== null ? formatUsdRounded(v4Mine.valueMicros) : `${formatShares(v4Mine.lp)} MAG7-V4LP` : "Waiting"}</strong>
    <small>{v4Account?.waiting ? `${mag7(v4Account.waiting.sharesMicros)} and ${usd(v4Account.waiting.dollarsMicros)} become LP tokens at the next NAV record. ` : ""}{v4Mine.lp > 0n ? `${formatSharePpm(v4Mine.sharePpm, true)} of the v4 pool` : "Pool details and more options can cancel it."}</small>
  </div> : null;
  const positionBlock = account.lpMicros > 0n && position && <div className="grb-liquidity-position">
    <span>Your liquidity</span>
    <strong>{position.valueMicros !== null ? formatUsdRounded(position.valueMicros) : `${formatShares(account.lpMicros)} MAG7-LP`}</strong>
    <small>{formatSharePpm(position.sharePpm, true)} of the pool · {formatSharesShort(position.sharesMicros, 4)} MAG7 and {formatUsdRounded(position.dollarsMicros)}{feeShare !== null && feeShare > 0n ? ` · at your share, the last 24 hours’ fees came to about ${formatUsdMicros(feeShare, feeShare < 10_000n ? 4 : 2)}` : ""}</small>
  </div>;
  const failureLine = failure && <p ref={failureRef} tabIndex={-1} className="grb-inline-error" role="alert">{failure.message}{failure.hash && <> <TxLink hash={failure.hash}>See the last transaction</TxLink></>}</p>;

  if (!expert) {
    const presets = [100n, 500n, 1_000n].map(value => value * ONE).filter(value => value <= account.dollarsMicros);
    const addProblem = tab === "add" ? (own ? rangeProblem : mixed ? strategyProblem : problem) : null;
    const ready = own ? Boolean(rangePlan) && !rangeProblem : mixed ? Boolean(strategyPlan) && !strategyProblem : Boolean(splitQuote);
    const v4Lp = v4Mine?.lp ?? 0n;
    const ownPositions = rangeAccount?.positions ?? [];
    const receipt = own && rangePlan
      ? `A position of your own: ${rangePlan.investMicros > 0n ? reuse ? `the ${mag7(reuse.sharesMicros)} already bought for the bins above` : `${usd(rangePlan.investMicros)} buys MAG7 for the bins above` : "no MAG7"}${rangePlan.dollarsMicros > 0n ? `, ${usd(rangePlan.dollarsMicros)} for the bins below` : ""} · ${rangeConfirmations} wallet confirmations`
      : mixed && strategyPlan
      ? `${reuse ? `With the ${mag7(reuse.sharesMicros)} already bought: ` : ""}${planQuote && !reuse?.added ? `${formatShares(planQuote.liquidity)} MAG7-LP now, ` : ""}${strategyPlan.v4 ? "v4 LP tokens at the next NAV record" : ""} · ${strategyConfirmations} wallet confirmations`
      : splitQuote ? `You receive ${formatShares(splitQuote.liquidity)} MAG7-LP · ${confirmations} wallet ${confirmations === 1 ? "confirmation" : "confirmations"}` : null;
    return shell(<>
      {!fresh && <p className="grb-caption" role="status">Updating your balances from Base Sepolia…</p>}
      {positionBlock}
      {v4Block}
      {rangePool && <RangePositions positions={ownPositions} pool={rangePool} disabled={!rangeFresh} onClose={position => { setFailure(null); void run(false, position); }} />}
      <div className="grb-wallet-balances bg-ord-bal">
        <div><b>{usd(account.dollarsMicros)}</b><span>dUSD</span><small className="grb-sr-only">Demo dollars, no value</small></div>
        <div><b>{formatShares(account.sharesMicros)}</b><span>MAG7</span>{nav !== null && account.sharesMicros > 0n && <small>{formatUsdRounded(dollarsFor(account.sharesMicros, nav))}</small>}</div>
      </div>
      {account.dollarsMicros < 20n * ONE && claimRow}
      <GasNotice address={address} gasWei={account.gasWei} onFunded={reader.retry} />
      {v4 && <StrategyPicker value={strategy} onChange={next => { onStrategy(next); setFailure(null); }} range={Boolean(range)} priceUsd={usdOf(rangePool?.priceMicros ?? nav)} />}
      <div className="grb-order-input">
        <label htmlFor="liquidity-simple" className="grb-sr-only">Demo dollars to add</label>
        <div><input id="liquidity-simple" inputMode="decimal" autoComplete="off" placeholder="0" value={tab === "add" ? dollarsText : ""} onChange={event => { setTab("add"); setMode("dollars"); setDollarsText(event.target.value); setFailure(null); }} aria-invalid={fresh && Boolean(dollarsText) && Boolean(addProblem)} aria-describedby="liquidity-simple-help" /><span>dUSD</span></div>
        <p id="liquidity-simple-help">{dollarsText && addProblem ? addProblem : receipt ?? `In your wallet: ${usd(account.dollarsMicros)}`}</p>
      </div>
      {(presets.length > 0 || account.dollarsMicros > 0n) && <div className="grb-order-presets" role="group" aria-label="Amount">
        {presets.map(value => <button type="button" key={String(value)} aria-pressed={dollarsOnly === value} onClick={() => { setTab("add"); setMode("dollars"); setDollarsText(plain(value)); setFailure(null); }}>${(value / ONE).toLocaleString("en-US")}</button>)}
        {account.dollarsMicros > 0n && <button type="button" aria-pressed={dollarsOnly === account.dollarsMicros} onClick={() => { setTab("add"); setMode("dollars"); setDollarsText(plain(account.dollarsMicros)); setFailure(null); }}>Max</button>}
      </div>}
      {failureLine}
      <button type="button" className="grb-button" disabled={tab !== "add" || Boolean(addProblem) || !ready} onClick={() => void run()}>Add liquidity{mixed || own ? `: ${strategyById(strategy.id).name}` : ""} <Icon name="arrow" size={17} /></button>
      {(account.lpMicros > 0n || v4Lp > 0n || Boolean(v4Account?.waiting) || ownPositions.length > 0) && <button type="button" className="grb-button is-secondary" disabled={!fresh || !v4Fresh || !rangeFresh} onClick={() => { setFailure(null); void run(true); }}>Withdraw all as demo dollars</button>}
      <p className="grb-caption">{own ? `${ownSides(own) === "below" ? "Your demo dollars go into bins below the price, buying MAG7 if it falls." : ownSides(own) === "above" ? "Your demo dollars buy MAG7 at the NAV for bins above the price, sold if it rises." : own.shape === "drawn" ? `${Math.round(ownAboveShare(own) * 100)}% of your demo dollars buy MAG7 at the NAV for the bins above the price, as you drew them; the rest fills the bins below.` : "Half your demo dollars buy MAG7 at the NAV for the bins above the price; the other half fills the bins below."} The position is yours alone: close it any time for its tokens and fees.` : mixed ? `Part of your demo dollars buys MAG7 at the NAV, then ${percent === 100 ? "both go into the v4 pool, which holds them near the NAV" : `${percent}% goes into the v4 pool at the NAV and the rest into the constant-product pool`}. The v4 pool's part becomes LP tokens at the next NAV record.` : "Part of your demo dollars buys MAG7 at the NAV, then both go into the pool."} Your wallet asks you to confirm each step. Demo dollars and MAG7 have no value.</p>
      <button type="button" className="grb-text-button" onClick={() => { setExpert(true); setFailure(null); }}>More options: both tokens, or part of your liquidity</button>
    </>);
  }

  return shell(<>
    <button type="button" className="grb-text-button grb-liquidity-simple-link" onClick={() => { setExpert(false); setTab("add"); setMode("dollars"); setReceive("both"); setFailure(null); }}>Back to the one-button view</button>
    {tabs}
    {!fresh && <p className="grb-caption" role="status">Updating your balances from Base Sepolia…</p>}
    {positionBlock}
    <div className="grb-wallet-balances bg-ord-bal">
      <div><b>{usd(account.dollarsMicros)}</b><span>dUSD</span><small className="grb-sr-only">Demo dollars, no value</small></div>
      <div><b>{formatShares(account.sharesMicros)}</b><span>MAG7</span>{nav !== null && account.sharesMicros > 0n && <small>{formatUsdRounded(dollarsFor(account.sharesMicros, nav))}</small>}</div>
    </div>
    {claimRow}
    <GasNotice address={address} gasWei={account.gasWei} onFunded={reader.retry} />
    {tab === "add" ? <>
      <div className="grb-segmented grb-liquidity-mode" role="group" aria-label="Deposit with">
        <button type="button" aria-pressed={mode === "pair"} onClick={() => { setMode("pair"); setFailure(null); }}>MAG7 + dUSD</button>
        <button type="button" aria-pressed={mode === "dollars"} onClick={() => { setMode("dollars"); setFailure(null); }}>dUSD only</button>
      </div>
      {mode === "pair" ? <div className="grb-liquidity-inputs">
        <div className="grb-order-input">
          <label htmlFor="liquidity-shares">MAG7</label>
          <div><input id="liquidity-shares" inputMode="decimal" autoComplete="off" placeholder="0" value={pair.anchor === "shares" ? pair.text : sharesDesired !== null ? plain(sharesDesired) : ""} onChange={event => { setPair({ anchor: "shares", text: event.target.value }); setFailure(null); }} aria-invalid={fresh && Boolean(pair.text) && Boolean(problem)} aria-describedby="liquidity-help" /><span>MAG7</span></div>
          <p>In your wallet: {formatShares(account.sharesMicros)}</p>
        </div>
        <div className="grb-order-input">
          <label htmlFor="liquidity-dollars">Demo dollars</label>
          <div><input id="liquidity-dollars" inputMode="decimal" autoComplete="off" placeholder="0" value={pair.anchor === "dollars" ? pair.text : dollarsDesired !== null ? plain(dollarsDesired) : ""} onChange={event => { setPair({ anchor: "dollars", text: event.target.value }); setFailure(null); }} aria-invalid={fresh && Boolean(pair.text) && Boolean(problem)} aria-describedby="liquidity-help" /><span>dUSD</span></div>
          <p>In your wallet: {usd(account.dollarsMicros)}</p>
        </div>
        <p className="grb-liquidity-help"><span id="liquidity-help">{pair.text && problem ? problem : "Type either amount; the other follows the pool’s ratio."}</span> {fresh && <button type="button" className="grb-lending-max" onClick={maxPair}>Max</button>}</p>
      </div> : <div className="grb-order-input">
        <label htmlFor="liquidity-dollars-only">Demo dollars to deposit</label>
        <div><input id="liquidity-dollars-only" inputMode="decimal" autoComplete="off" placeholder="0" value={dollarsText} onChange={event => { setDollarsText(event.target.value); setFailure(null); }} aria-invalid={fresh && Boolean(dollarsText) && Boolean(problem)} aria-describedby="liquidity-only-help" /><span>dUSD</span></div>
        <p><span id="liquidity-only-help">{dollarsText && problem ? problem : `In your wallet: ${usd(account.dollarsMicros)}`}</span>{fresh && account.dollarsMicros > 0n && <> · <button type="button" className="grb-lending-max" onClick={() => setDollarsText(plain(account.dollarsMicros))}>Max</button></>}</p>
      </div>}
      <div className="grb-order-estimate"><span>LP tokens you receive</span><strong>{quote ? formatShares(quote.liquidity) : "—"} <small>MAG7-LP</small></strong></div>
      <dl className="grb-facts">
        {mode === "dollars" && split && <>
          <div><dt>Invested at the NAV</dt><dd>{usd(split.investMicros)} for {mag7(split.sharesMicros)}</dd></div>
          <div><dt>Deposited with it</dt><dd>{usd(split.dollarsMicros)}</dd></div>
        </>}
        {mode === "pair" && pairQuote && <div><dt>You deposit</dt><dd>{mag7(pairQuote.sharesMicros)} and {usd(pairQuote.dollarsMicros)}</dd></div>}
        <div><dt>Value at the NAV</dt><dd>{quote && nav !== null ? formatUsdRounded(quote.sharesMicros * nav / ONE + quote.dollarsMicros) : "—"}</dd></div>
        <div><dt>Your share of the pool</dt><dd>{after ? formatSharePpm(after.lp * ONE / after.supply, after.lp > 0n) : position ? formatSharePpm(position.sharePpm, account.lpMicros > 0n) : "—"}</dd></div>
        <div><dt>Wallet confirmations</dt><dd>{quote ? confirmations : "—"}</dd></div>
      </dl>
    </> : <>
      <div className="grb-order-input">
        <label htmlFor="liquidity-remove">LP tokens to withdraw</label>
        <div><input id="liquidity-remove" inputMode="decimal" autoComplete="off" placeholder="0" value={removeText} onChange={event => { setRemoveText(event.target.value); setFailure(null); }} aria-invalid={fresh && Boolean(removeText) && Boolean(problem)} aria-describedby="liquidity-remove-help" /><span>MAG7-LP</span></div>
        <p id="liquidity-remove-help">{removeText && problem ? problem : `Yours: ${formatShares(account.lpMicros)} MAG7-LP`}</p>
      </div>
      <div className="grb-order-presets" role="group" aria-label="Part of your liquidity">{([25n, 50n, 75n, 100n] as const).map(percent => {
        const value = percent === 100n ? account.lpMicros : account.lpMicros * percent / 100n;
        return <button type="button" key={String(percent)} disabled={account.lpMicros === 0n} aria-pressed={lpAmount === value && value > 0n} onClick={() => { setRemoveText(plain(value)); setFailure(null); }}>{percent === 100n ? "All" : `${percent}%`}</button>;
      })}</div>
      <div className="grb-segmented grb-liquidity-mode" role="group" aria-label="Receive">
        <button type="button" aria-pressed={receive === "both"} onClick={() => { setReceive("both"); setFailure(null); }}>MAG7 + dUSD</button>
        <button type="button" aria-pressed={receive === "dollars"} onClick={() => { setReceive("dollars"); setFailure(null); }}>dUSD only</button>
      </div>
      <div className="grb-order-estimate"><span>You receive</span><strong>{!removal ? "—" : receive === "dollars" && nav !== null ? usd(removal.dollarsMicros + dollarsFor(removal.sharesMicros, nav)) : `${formatSharesShort(removal.sharesMicros, 4)} MAG7`}{removal && receive === "both" && <>{" "}<small>and {usd(removal.dollarsMicros)}</small></>}</strong></div>
      <dl className="grb-facts">
        {removal && receive === "dollars" && <div><dt>MAG7 redeemed at the NAV</dt><dd>{mag7(removal.sharesMicros)}</dd></div>}
        <div><dt>Value at the NAV</dt><dd>{removal && nav !== null ? formatUsdRounded(removal.dollarsMicros + dollarsFor(removal.sharesMicros, nav)) : "—"}</dd></div>
        <div><dt>{receive === "dollars" ? "Minimum from the pool" : "Minimum accepted"}</dt><dd>{removal ? `${mag7(withSlippage(removal.sharesMicros))} and ${usd(withSlippage(removal.dollarsMicros))}` : "—"}</dd></div>
        {receive === "dollars" && <div><dt>Minimum for the MAG7</dt><dd>{removal && nav !== null ? `99% of its value at the NAV, ${usd(withSlippage(dollarsFor(removal.sharesMicros, nav)))} now` : "—"}</dd></div>}
        <div><dt>Wallet confirmations</dt><dd>{removal ? confirmations : "—"}</dd></div>
      </dl>
    </>}
    {failureLine}
    <button type="button" className="grb-button" disabled={Boolean(problem) || (tab === "add" ? !quote : !removal)} onClick={() => void run()}>{tab === "add" ? "Add liquidity" : "Withdraw"} <Icon name="arrow" size={17} /></button>
    <p className="grb-caption">{tab === "add"
      ? mode === "dollars" ? "Part of your demo dollars is invested at the fund at the NAV, then deposited with the rest. If the pool’s price moves more than 1% first, the deposit does not go through and the MAG7 stays in your wallet."
        : "Deposits go in at the pool’s ratio. If it moves more than 1% before the transaction is mined, or 10 minutes pass, nothing is deposited."
      : receive === "dollars" ? "You receive your share of both tokens, then the fund redeems the MAG7 at the NAV. If the pool moves more than 1% first, nothing is withdrawn; if the NAV moves more than 1% before the redemption, the MAG7 stays in your wallet."
        : "You receive your share of both tokens. If the pool moves more than 1% before the transaction is mined, nothing is withdrawn."} Demo dollars and MAG7 have no value.</p>
  </>);
}

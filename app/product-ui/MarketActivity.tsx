"use client";

import Link from "next/link";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { DEMO_ORDER_EVENT, formatSharesShort } from "@/lib/demo/format";
import { formatUsdMicros, formatUsdRounded } from "@/lib/nav-display";
import { relativeTime } from "@/lib/product-market";
import {
  ACTIVITY_HIGHLIGHTS, activityFirstBlock, ACTIVITY_LIMIT, isArbitrage, isHighlight, mergeActivity, parseActivityDay, parseActivityIndex, parseHighlights, readActivityTail, withNewerRows,
  type ActivityDay, type ActivityKind, type MarketActivity,
} from "@/lib/stocks/activity";
import { fundExplorer, fundRpc, pricePerShare } from "@/lib/stocks/fund";
import { deployedAddress } from "@/lib/deployment";
import { useMarket } from "./MarketProvider";
import { Icon, Skeleton } from "./Icons";
import { useWalletAccount } from "./WalletAccount";
import { activityApiDeployed, fetchWhenDeployed } from "./deployedFetch";

// Market activity for MAG7 on Base Sepolia: orders at the fund, trades in the pool, the keeper's
// arbitrage and the lending market, on the MAG7 page and in brief on Markets. The app's scheduled job
// keeps the latest rows and their 24-hour figures (GET /api/v1/mag7/activity); a page reads the
// blocks since, every minute and after an order here, and adds them to both.

const SHOWN = 4;

type Loaded = { rows: MarketActivity[]; highlights: MarketActivity[]; day: ActivityDay | null; head: number; complete: boolean; readAt: number };
type Activity = { loaded: Loaded | null; failed: boolean; retry: () => void };

function useActivityLoader(): Activity {
  const [state, setState] = useState<{ loaded: Loaded | null; failed: boolean }>({ loaded: null, failed: false });
  const [minBlock, setMinBlock] = useState(0);
  const [reload, setReload] = useState(0);
  // Rows and the last block this page has read, so each refresh reads only newer blocks.
  const seen = useRef<{ rows: MarketActivity[]; highlights: MarketActivity[]; head: number }>({ rows: [], highlights: [], head: 0 });
  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      const body = await fetchWhenDeployed(activityApiDeployed(), "/api/v1/mag7/activity", { cache: "no-store", signal: controller.signal })
        .then(response => response.ok ? response.json() as Promise<{ day?: unknown; highlights?: unknown }> : null)
        .catch(() => null);
      const served = parseActivityIndex(body);
      const servedDay = served ? parseActivityDay(body?.day) : null;
      const tail = await readActivityTail(served, fundRpc({ signal: controller.signal }), { after: seen.current.head || undefined, minBlock });
      const rows = mergeActivity(seen.current.rows, tail.rows);
      // Marked on the NAV chart: the served arbitrages and large orders, and any this page read since.
      const highlights = mergeActivity(seen.current.highlights, [...parseHighlights(body?.highlights), ...rows.filter(isHighlight)], ACTIVITY_HIGHLIGHTS);
      seen.current = { rows, highlights, head: Math.max(seen.current.head, tail.head) };
      // The served figures count up to the served block; rows this page read since are added.
      const day = served && servedDay ? withNewerRows(servedDay, rows.filter(row => row.block > served.toBlock)) : null;
      return { rows, highlights, day, head: seen.current.head, complete: served !== null && (served.fromBlock <= activityFirstBlock() || served.rows.length >= ACTIVITY_LIMIT), readAt: Date.now() };
    })()
      .then(loaded => { if (!controller.signal.aborted) setState({ loaded, failed: false }); })
      .catch(() => { if (!controller.signal.aborted) setState(previous => ({ ...previous, failed: true })); });
    return () => controller.abort();
  }, [minBlock, reload]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) setReload(value => value + 1); }, 60_000);
    // An order on this page: read again up to its block.
    const onOrder = (event: Event) => {
      const block = (event as CustomEvent<{ block?: number }>).detail?.block;
      if (typeof block === "number") setMinBlock(current => Math.max(current, block));
      else setReload(value => value + 1);
    };
    window.addEventListener(DEMO_ORDER_EVENT, onOrder);
    return () => { window.clearInterval(timer); window.removeEventListener(DEMO_ORDER_EVENT, onOrder); };
  }, []);
  return { ...state, retry: () => setReload(value => value + 1) };
}

const ActivityContext = createContext<Activity | null>(null);

/** Reads the market activity once for a screen: its lists and the NAV chart's markers share it. */
export function ActivityProvider({ children }: { children: ReactNode }) {
  return <ActivityContext.Provider value={useActivityLoader()}>{children}</ActivityContext.Provider>;
}

function useMarketActivity(): Activity {
  const value = useContext(ActivityContext);
  if (!value) throw new Error("ActivityProvider is required");
  return value;
}

export type ChartEvent = { key: string; at: string; kind: "arbitrage" | "order"; title: string; detail: string; amount: string };

/** The keeper's arbitrage and orders of $1,000 or more, for the NAV chart; none outside a provider. */
export function useChartEvents(): ChartEvent[] {
  const highlights = useContext(ActivityContext)?.loaded?.highlights ?? [];
  return highlights.map(row => ({ key: `${row.hash}:${row.logIndex}`, at: row.at, kind: isArbitrage(row.kind) ? "arbitrage" : "order", ...describe(row) }));
}

const usd = (micros: bigint | null) => micros === null ? "—" : formatUsdMicros(micros, 2);
/** Earnings of under a cent keep four decimals, so they do not read as $0.00. */
const earnedUsd = (micros: bigint) => formatUsdMicros(micros, micros > 0n && micros < 10_000n ? 4 : 2);
const mag7 = (micros: bigint | null) => micros === null ? "—" : `${formatSharesShort(micros, 4)} MAG7`;
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

const ICONS: Record<ActivityKind, Parameters<typeof Icon>[0]["name"]> = {
  invest: "arrow", redeem: "back", buy: "arrow", sell: "back", addLiquidity: "market", removeLiquidity: "market", arbitrage: "refresh", rangeArbitrage: "refresh",
  v4Buy: "arrow", v4Sell: "back", v4Deposit: "market", v4Withdraw: "market",
  deposit: "lock", withdrawCollateral: "back", borrow: "wallet", repay: "check", lend: "arrow", withdraw: "back", liquidate: "info",
  callDeposit: "lock", callWithdraw: "back", callBuy: "activity", callClaim: "check",
  putDeposit: "lock", putWithdraw: "back", putBuy: "shield", putClaim: "check",
};

/** What a row says: its title, the detail under it, and the amount beside it. */
function describe(row: MarketActivity): { title: string; detail: string; amount: string } {
  const price = row.dollarsMicros !== null && row.sharesMicros ? formatUsdMicros(pricePerShare(row.dollarsMicros, row.sharesMicros), 2) : "—";
  switch (row.kind) {
    case "invest": return { title: "Invested at the NAV", detail: `${mag7(row.sharesMicros)} at ${usd(row.navMicros)}`, amount: usd(row.dollarsMicros) };
    case "redeem": return { title: "Redeemed at the NAV", detail: `${mag7(row.sharesMicros)} at ${usd(row.navMicros)}`, amount: usd(row.dollarsMicros) };
    case "buy": return { title: "Bought in the pool", detail: `${mag7(row.sharesMicros)} at ${price}`, amount: usd(row.dollarsMicros) };
    case "sell": return { title: "Sold in the pool", detail: `${mag7(row.sharesMicros)} at ${price}`, amount: usd(row.dollarsMicros) };
    case "addLiquidity": return { title: "Added pool liquidity", detail: `With ${mag7(row.sharesMicros)}`, amount: usd(row.dollarsMicros) };
    case "removeLiquidity": return { title: "Removed pool liquidity", detail: `With ${mag7(row.sharesMicros)}`, amount: usd(row.dollarsMicros) };
    case "arbitrage":
    case "rangeArbitrage": {
      const profit = row.dollarsOutMicros !== null && row.dollarsMicros !== null && row.dollarsOutMicros > row.dollarsMicros ? row.dollarsOutMicros - row.dollarsMicros : 0n;
      const earned = `earned ${earnedUsd(profit)}`;
      const pool = row.kind === "rangeArbitrage" ? "the range pool" : "the pool";
      return {
        title: row.kind === "rangeArbitrage" ? "Closed the range pool’s gap to the NAV" : "Closed the gap to the NAV",
        detail: row.boughtInPool ? `Bought ${mag7(row.sharesMicros)} in ${pool}, redeemed at the fund, ${earned}` : `Invested at the fund, sold ${mag7(row.sharesMicros)} in ${pool}, ${earned}`,
        amount: usd(row.dollarsMicros),
      };
    }
    case "v4Buy": return { title: "Bought in the v4 pool", detail: `${mag7(row.sharesMicros)} at ${price}`, amount: usd(row.dollarsMicros) };
    case "v4Sell": return { title: "Sold in the v4 pool", detail: `${mag7(row.sharesMicros)} at ${price}`, amount: usd(row.dollarsMicros) };
    case "v4Deposit": return { title: "Deposited in the v4 pool", detail: `With ${mag7(row.sharesMicros)}, LP tokens at the next NAV record`, amount: usd(row.dollarsMicros) };
    case "v4Withdraw": return { title: "Withdrew from the v4 pool", detail: `With ${mag7(row.sharesMicros)}`, amount: usd(row.dollarsMicros) };
    case "deposit": return { title: "Deposited collateral", detail: "MAG7 to borrow against", amount: mag7(row.sharesMicros) };
    case "withdrawCollateral": return { title: "Withdrew collateral", detail: "MAG7 back to the wallet", amount: mag7(row.sharesMicros) };
    case "borrow": return { title: "Borrowed", detail: "Demo dollars against MAG7", amount: usd(row.dollarsMicros) };
    case "repay": return { title: "Repaid a loan", detail: "Demo dollars, with interest", amount: usd(row.dollarsMicros) };
    case "lend": return { title: "Lent demo dollars", detail: "Receiving the interest borrowers pay", amount: usd(row.dollarsMicros) };
    case "withdraw": return { title: "Withdrew lent dollars", detail: "With interest", amount: usd(row.dollarsMicros) };
    case "liquidate": return { title: "Liquidated a loan", detail: `Repaid for ${row.borrower ? short(row.borrower) : "a borrower"}, took ${mag7(row.sharesMicros)}`, amount: usd(row.dollarsMicros) };
    case "callDeposit": return { title: "Deposited at the call desk", detail: "MAG7 for the next weekly epoch", amount: mag7(row.sharesMicros) };
    case "callWithdraw": return { title: "Took back a call desk deposit", detail: "Before its epoch started", amount: mag7(row.sharesMicros) };
    case "callBuy": return { title: "Bought covered calls", detail: `On ${mag7(row.sharesMicros)}, NAV ${usd(row.navMicros)}`, amount: usd(row.dollarsMicros) };
    case "callClaim": return { title: "Claimed from the call desk", detail: `${mag7(row.sharesMicros)} and premiums`, amount: usd(row.dollarsMicros) };
    case "putDeposit": return { title: "Deposited at the put desk", detail: "Demo-dollar collateral for the next weekly epoch", amount: usd(row.dollarsMicros) };
    case "putWithdraw": return { title: "Took back a put desk deposit", detail: "Before its epoch started", amount: usd(row.dollarsMicros) };
    case "putBuy": return { title: "Bought cash-secured puts", detail: `On ${mag7(row.sharesMicros)}, NAV ${usd(row.navMicros)}`, amount: usd(row.dollarsMicros) };
    case "putClaim": return { title: "Claimed from the put desk", detail: "Collateral, premiums or a payout", amount: usd(row.dollarsMicros) };
  }
}

/** The rows, each linked to its transaction on Basescan. */
function ActivityList({ rows, clock, mine, label = "Latest market activity" }: { rows: MarketActivity[]; clock: number; mine: string | null; label?: string }) {
  const who = (account: string) => account === mine ? "You" : account === deployedAddress("keeper") ? "Automated arbitrage" : short(account);
  return <ul className="grb-activity-list" aria-label={label}>{rows.map(row => {
    const text = describe(row);
    return <li key={`${row.hash}:${row.logIndex}`}><a href={fundExplorer.tx(row.hash)} target="_blank" rel="noreferrer">
      <span className={`grb-transaction-symbol is-${row.kind}`}><Icon name={ICONS[row.kind]} size={18} /></span>
      <span><b>{text.title}</b><small>{text.detail} · {who(row.account)}</small></span>
      {/* A block stamped a moment ahead of this device's clock reads as just now. */}
      <span><b>{text.amount}</b><small><time dateTime={row.at}>{relativeTime(row.at, Math.max(clock, Date.parse(row.at)))}</time></small></span>
      <Icon name="external" size={14} /><span className="grb-sr-only"> (opens in a new tab)</span>
    </a></li>;
  })}</ul>;
}

/** Placeholder rows and figures while the first read of the activity is on its way. */
function ActivityLoading({ rows, figures = true }: { rows: number; figures?: boolean }) {
  return <div className="grb-activity-loading" role="status">
    <span className="grb-sr-only">Reading market activity from Base Sepolia…</span>
    {figures && <div className="grb-activity-day is-loading" aria-hidden="true">{[0, 1, 2, 3].map(item => <div key={item}><Skeleton width={84} /><Skeleton width={64} className="is-large" /><Skeleton width="80%" /></div>)}</div>}
    <ul className="grb-activity-list is-loading" aria-hidden="true">{Array.from({ length: rows }, (_, item) => <li key={item}><span><Skeleton className="is-symbol" /><span><Skeleton width="56%" /><Skeleton width="78%" /></span><span><Skeleton width={58} /><Skeleton width={42} /></span></span></li>)}</ul>
  </div>;
}

/** ", 24h", or ", since 11:59 UTC" while the index holds less than a day: the window each figure covers. */
export const dayWindow = (day: { complete: boolean; since: string }) => day.complete ? ", 24h" : ` since ${new Date(day.since).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;

/** The last 24 hours in four figures, or as much of them as the index holds. */
function DayFigures({ day }: { day: ActivityDay }) {
  const window = dayWindow(day);
  return <>
    <dl className={`grb-activity-day${BigInt(day.volumeMicros) === 0n && !day.trades && !day.arbitrages && !day.loans ? " is-quiet" : ""}`} aria-label={`Market activity${window}`}>
      <div><dt>Volume{window}</dt><dd><strong>{formatUsdRounded(day.volumeMicros)}</strong><small>Orders at the fund and in the pool</small></dd></div>
      <div><dt>Trades{window}</dt><dd><strong>{day.trades.toLocaleString("en-US")}</strong><small>At the NAV, in the pool and arbitrage</small></dd></div>
      <div><dt>Arbitrage{window}</dt><dd><strong>{day.arbitrages.toLocaleString("en-US")}</strong><small>{day.earnedMicros > 0n ? `Earned ${earnedUsd(day.earnedMicros)} closing gaps to the NAV` : "Keeps the pool at the NAV"}</small></dd></div>
      <div><dt>Loan actions{window}</dt><dd><strong>{day.loans.toLocaleString("en-US")}</strong><small>Collateral, loans and lending</small></dd></div>
    </dl>
  </>;
}

/** The page clock, the connected wallet and the loaded activity, shared by both views. */
function useActivityView() {
  const activity = useMarketActivity();
  const { now } = useMarket();
  const { address, source } = useWalletAccount();
  // Rows read after the page's clock last ticked are timed from when they were read.
  const clock = Math.max(now, activity.loaded?.readAt ?? 0);
  return { ...activity, clock, mine: source === "wallet" && address ? address.toLowerCase() : null };
}

export function MarketActivitySection() {
  const { loaded, failed, retry, clock, mine } = useActivityView();
  const [expanded, setExpanded] = useState(false);
  const rows = loaded?.rows ?? [];
  return <section id="activity" className="grb-fund grb-market-activity" aria-labelledby="activity-title">
    <header className="grb-section-heading"><div><h2 id="activity-title">Market activity</h2><p>Orders at the fund and in the pool, arbitrage and loans, as recorded on Base Sepolia.</p></div></header>
    {loaded?.day && <DayFigures day={loaded.day} />}
    {!loaded ? failed ? <p className="grb-inline-error" role="status">Market activity could not be read right now. <button type="button" className="grb-text-button" onClick={retry}>Try again</button></p> : <ActivityLoading rows={SHOWN} />
      : rows.length === 0 ? <p className="grb-empty-note">No trades yet. Orders, pool trades and loans appear here as they are recorded.</p>
      : <ActivityList rows={expanded ? rows : rows.slice(0, SHOWN)} clock={clock} mine={mine} />}
    {rows.length > SHOWN && <button type="button" className="grb-text-button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? "Show fewer" : `Show all ${rows.length}`}</button>}
    <p className="grb-caption">{loaded && !loaded.complete ? "Earlier activity appears as it is read from Base Sepolia. " : ""}Each row opens its transaction on Basescan. Demo dollars and MAG7 have no value.</p>
  </section>;
}

/** Markets: the last 24 hours and the latest four rows, with the full list on the MAG7 page. */
export function MarketPulse() {
  const { loaded, failed, clock, mine } = useActivityView();
  // Markets stays as it was when the chain cannot be read; the MAG7 page says why.
  if (failed && !loaded) return null;
  return <section className="grb-market-pulse" aria-labelledby="pulse-title">
    <header className="grb-section-heading"><div><h2 id="pulse-title">Market activity</h2><p>The latest orders, arbitrage and loans in MAG7 on Base Sepolia.</p></div><Link prefetch={false} href="/products/mag7#activity">View all <Icon name="arrow" size={16} /></Link></header>
    {loaded?.day && <DayFigures day={loaded.day} />}
    {!loaded ? <ActivityLoading rows={4} />
      : loaded.rows.length === 0 ? <p className="grb-empty-note">No trades yet. Orders, pool trades and loans appear here as they are recorded.</p>
      : <ActivityList rows={loaded.rows.slice(0, 4)} clock={clock} mine={mine} />}
  </section>;
}

/** Each pool's side of the activity: trades in it, the keeper's arbitrage through it, and liquidity. */
const POOL_KINDS = new Set<ActivityKind>(["buy", "sell", "addLiquidity", "removeLiquidity", "arbitrage"]);
const V4_KINDS = new Set<ActivityKind>(["v4Buy", "v4Sell", "v4Deposit", "v4Withdraw"]);

/** The last 24 hours' figures from the activity read for this screen; null until read. */
export function useActivityDay(): { day: ActivityDay | null; pending: boolean } {
  const activity = useContext(ActivityContext);
  return { day: activity?.loaded?.day ?? null, pending: Boolean(activity && !activity.loaded && !activity.failed) };
}

/** Pools: the latest trades, arbitrage and liquidity in the MAG7/dUSD pool. */
export function PoolActivitySection({ pool = "live" }: { pool?: "live" | "v4" }) {
  const { loaded, failed, retry, clock, mine } = useActivityView();
  const [expanded, setExpanded] = useState(false);
  const kinds = pool === "v4" ? V4_KINDS : POOL_KINDS;
  const rows = (loaded?.rows ?? []).filter(row => kinds.has(row.kind));
  return <section id="pool-activity" className="grb-fund grb-market-activity" aria-labelledby="pool-activity-title">
    <header className="grb-section-heading"><div><h2 id="pool-activity-title">Pool activity</h2><p>{pool === "v4"
      ? "Trades through the router and deposits and withdrawals in the Uniswap v4 pool, as recorded on Base Sepolia."
      : "Trades, arbitrage and liquidity in the MAG7/dUSD pool, as recorded on Base Sepolia."}</p></div></header>
    {!loaded ? failed ? <p className="grb-inline-error" role="status">Pool activity could not be read right now. <button type="button" className="grb-text-button" onClick={retry}>Try again</button></p> : <ActivityLoading rows={5} figures={false} />
      : rows.length === 0 ? <p className="grb-empty-note">No pool trades among the latest market activity. Trades and deposits appear here as they are recorded.</p>
      : <ActivityList rows={expanded ? rows : rows.slice(0, SHOWN)} clock={clock} mine={mine} label="Latest pool activity" />}
    {rows.length > SHOWN && <button type="button" className="grb-text-button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? "Show fewer" : `Show all ${rows.length}`}</button>}
    <p className="grb-caption">Each row opens its transaction on Basescan. <Link prefetch={false} href="/products/mag7#activity">All market activity</Link></p>
  </section>;
}

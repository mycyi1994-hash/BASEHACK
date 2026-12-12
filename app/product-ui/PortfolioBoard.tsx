"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatUsdMicros, formatUsdRounded } from "@/lib/nav-display";
import { DEMO_ORDER_EVENT, formatShares } from "@/lib/demo/format";
import { readCallDesk } from "@/lib/calls/desk";
import { readPutDesk } from "@/lib/puts/desk";
import { dollarsFor, readFundAccount, type FundAccount } from "@/lib/stocks/fund";
import { formatWadPercent, readLending, type LendingAccount, type LendingMarket } from "@/lib/stocks/lending";
import { liquidityPosition, readLiquidity } from "@/lib/stocks/liquidity";
import { readV4Pool, v4PoolDeployment } from "@/lib/stocks/v4-liquidity";
import { CURVES, ProfileChart } from "./Earn";
import { fetchWhenDeployed, navApiDeployed } from "./deployedFetch";
import { v4Position } from "./PoolsV4";

/** What one position is worth now, or why it is not shown. Every figure is read from the chain for this wallet. */
type Row = {
  id: string; name: string; kind: string; what: string; href: string; action: string;
  /** In dollars at the recorded NAV; null when it could not be read. */
  valueMicros: bigint | null;
  facts: { name: string; value: string }[];
  line: string; guide?: string; mark?: string;
};

type Reads = {
  fund: FundAccount | null;
  lending: { market: LendingMarket; account: LendingAccount | null } | null;
  poolMicros: bigint | null; poolShares: bigint; v4Micros: bigint | null;
  calls: { pending: bigint; current: bigint; held: bigint } | null;
  /** The last recorded NAV a share: the fund's own while it is fresh, else the latest record the NAV API serves. */
  navMicros: bigint | null;
  puts: { pending: bigint; current: bigint; held: bigint } | null;
};

const EXTRA: Record<string, { line: string; guide?: string }> = {
  mag7: { line: "M16 96 L52 72 L84 82 L124 46 L164 58 L224 26" },
  dusd: { line: "M16 64 H224", guide: "M16 64 H224" },
  stocks: { line: "M16 100 L46 62 L76 84 L108 42 L140 70 L172 38 L224 54" },
};
const usd = (micros: bigint | null) => micros === null ? "—" : formatUsdRounded(micros);

function useReads(address: string): { reads: Reads | null; at: number } {
  const [state, setState] = useState<{ owner: string; reads: Reads; at: number } | null>(null);
  useEffect(() => {
    let alive = true;
    const v4 = v4PoolDeployment();
    const load = () => Promise.all([
      readFundAccount(address).catch(() => null),
      readLending(address).catch(() => null),
      readLiquidity(address).catch(() => null),
      v4 ? readV4Pool(v4, address).catch(() => null) : Promise.resolve(null),
      readCallDesk(address).catch(() => null),
      readPutDesk(address).catch(() => null),
      fetchWhenDeployed(navApiDeployed(), "/api/v1/mag7", { cache: "no-store" }).then(response => response.ok ? response.json() : null).catch(() => null),
    ]).then(([fund, lending, liquidity, v4Read, calls, puts, record]) => {
      if (!alive) return;
      const recorded = typeof record?.nav?.perShareMicros === "string" ? BigInt(record.nav.perShareMicros) : null;
      const nav = fund?.nav.navMicros ?? recorded;
      const lp = liquidity?.account?.lpMicros ?? 0n;
      const pooled = liquidity && lp > 0n ? liquidityPosition(lp, liquidity.pool, nav) : null;
      const v4Mine = v4Read?.account ? v4Position(v4Read.pool, v4Read.account) : null;
      setState({ owner: address, at: Date.now(), reads: {
        fund, lending, navMicros: nav,
        poolMicros: liquidity ? (pooled?.valueMicros ?? 0n) : null, poolShares: pooled?.sharesMicros ?? 0n,
        v4Micros: v4Read ? (v4Mine && v4Mine.lp > 0n ? v4Mine.valueMicros ?? 0n : 0n) : null,
        calls: calls?.account ? { pending: calls.account.pendingDeposit, current: calls.account.currentDeposit, held: calls.account.currentCalls } : null,
        puts: puts?.account ? { pending: puts.account.pendingDeposit, current: puts.account.currentDeposit, held: puts.account.currentPuts } : null,
      } });
    });
    void load();
    window.addEventListener(DEMO_ORDER_EVENT, load);
    return () => { alive = false; window.removeEventListener(DEMO_ORDER_EVENT, load); };
  }, [address]);
  return state?.owner === address ? { reads: state.reads, at: state.at } : { reads: null, at: 0 };
}

function rows(reads: Reads | null, stocks: { valueMicros: bigint | null; held: number; total: number }): Row[] {
  const fund = reads?.fund ?? null;
  const nav = reads?.navMicros ?? null;
  const at = (shares: bigint) => nav === null ? null : dollarsFor(shares, nav);
  const loan = reads?.lending?.account ?? null;
  const market = reads?.lending?.market ?? null;
  const pool = reads && reads.poolMicros !== null && reads.v4Micros !== null ? reads.poolMicros + reads.v4Micros : reads?.poolMicros ?? reads?.v4Micros ?? null;
  const callShares = reads?.calls ? reads.calls.pending + reads.calls.current : null;
  const putDollars = reads?.puts ? reads.puts.pending + reads.puts.current : null;
  return [
    { id: "mag7", name: "MAG7", kind: "Basket", what: "In this wallet", href: "/products/mag7#investment", action: "Buy MAG7", ...EXTRA.mag7, valueMicros: fund ? at(fund.sharesMicros) : null,
      facts: [{ name: "Shares", value: fund ? formatShares(fund.sharesMicros) : "—" }, { name: "Last NAV a share", value: nav === null ? "—" : formatUsdMicros(nav, 2) }] },
    { id: "dusd", name: "Demo dollars", kind: "Cash", what: "dUSD on Base Sepolia", href: "/start", action: "Get demo dollars", ...EXTRA.dusd, valueMicros: fund ? fund.dollarsMicros : null,
      facts: [{ name: "Balance", value: fund ? `${formatUsdMicros(fund.dollarsMicros, 2)} dUSD` : "—" }, { name: "Value", value: "Demo funds, no value" }] },
    { id: "calls", name: "Covered calls", kind: "Options", what: "MAG7 deposited", href: "/options", action: "Open Calls", ...CURVES.calls, mark: "Strike", valueMicros: callShares === null ? null : at(callShares) ?? null,
      facts: [{ name: "Deposited", value: callShares === null ? "—" : `${formatShares(callShares)} MAG7` }, { name: "Calls held", value: reads?.calls ? formatShares(reads.calls.held) : "—" }] },
    { id: "puts", name: "Cash-secured puts", kind: "Options", what: "dUSD deposited", href: "/options/puts", action: "Open Puts", ...CURVES.puts, mark: "Strike", valueMicros: putDollars,
      facts: [{ name: "Deposited", value: putDollars === null ? "—" : `${formatUsdMicros(putDollars, 2)} dUSD` }, { name: "Puts held", value: reads?.puts ? formatShares(reads.puts.held) : "—" }] },
    { id: "pools", name: "Liquidity", kind: "Liquidity", what: "Both MAG7 / dUSD pools", href: "/pools", action: "Open Pools", ...CURVES["v4-pool"], mark: "Market closed", valueMicros: pool,
      facts: [{ name: "Constant-product pool", value: usd(reads?.poolMicros ?? null) }, { name: "Uniswap v4 pool", value: usd(reads?.v4Micros ?? null) }] },
    { id: "lent", name: "Lending", kind: "Lending", what: "dUSD supplied", href: "/borrow", action: "Open Lending", ...CURVES.borrow, valueMicros: loan ? loan.suppliedMicros : market ? 0n : null,
      facts: [{ name: "Supplied", value: loan ? `${formatUsdMicros(loan.suppliedMicros, 2)} dUSD` : "—" }, { name: "Lending rate a year", value: market ? formatWadPercent(market.supplyRateWad) : "—" }] },
    { id: "loan", name: "Loan", kind: "Lending", what: "MAG7 collateral less debt", href: "/borrow", action: "Open Borrow", ...CURVES.borrow, mark: "Liquidation line", valueMicros: loan ? (at(loan.collateralMicros) ?? 0n) - loan.debtMicros : market ? 0n : null,
      facts: [{ name: "Collateral", value: loan ? `${formatShares(loan.collateralMicros)} MAG7` : "—" }, { name: "Debt", value: loan ? formatUsdMicros(loan.debtMicros, 2) : "—" }] },
    { id: "stocks", name: "Tokenized stocks", kind: "Base mainnet", what: "The seven stocks in MAG7", href: "/products/mag7", action: "See MAG7", ...EXTRA.stocks, valueMicros: stocks.valueMicros,
      facts: [{ name: "Stocks held", value: `${stocks.held} of ${stocks.total}` }, { name: "Prices", value: "From the latest NAV record" }] },
  ];
}

/** Portfolio as a board: the chosen position in detail, every position in a directory beside it, and where it was read below. */
export function PortfolioBoard({ address, stocks, onViewAnother, watching }: {
  address: string; stocks: { valueMicros: bigint | null; held: number; total: number; block: number | null };
  onViewAnother: () => void; watching: boolean;
}) {
  const owner = address;
  const { reads } = useReads(address);
  const list = rows(reads, stocks);
  const known = list.filter(row => row.valueMicros !== null);
  const total = known.reduce((sum, row) => sum + (row.valueMicros! > 0n ? row.valueMicros! : 0n), 0n);
  const largest = [...known].sort((a, b) => (b.valueMicros! > a.valueMicros! ? 1 : b.valueMicros! < a.valueMicros! ? -1 : 0))[0];
  const [picked, setPicked] = useState<string | null>(null);
  const chosenId = picked ?? (largest && largest.valueMicros! > 0n ? largest.id : "mag7");
  const row = list.find(item => item.id === chosenId) ?? list[0];
  const share = row.valueMicros !== null && total > 0n && row.valueMicros > 0n ? Number(row.valueMicros * 10_000n / total) / 100 : 0;
  return <>
    <div className="bg-earn-board">
      <section className="bg-card bg-earn-detail" aria-labelledby="pf-detail-title" aria-live="polite">
        <header><h2>Position detail</h2><span className="bg-earn-chip">{row.kind}</span></header>
        <p className="bg-earn-name"><b id="pf-detail-title">{row.name}</b><span>{row.what}</span></p>
        <strong className="bg-earn-big" key={`big-${row.id}`}>{reads || row.id === "stocks" ? usd(row.valueMicros) : "…"}</strong>
        <ProfileChart key={row.id} id={`pf-${row.id}`} line={row.line} guide={row.guide} mark={row.mark} caption="Position profile" />
        <dl className="bg-earn-facts">
          {row.facts.map(fact => <div key={fact.name}><dt>{fact.name}</dt><dd>{fact.value}</dd></div>)}
          <div><dt>Share of portfolio</dt><i aria-hidden="true"><i style={{ width: `${share.toFixed(1)}%` }} /></i><dd>{share.toFixed(0)}%</dd></div>
        </dl>
        <footer><small>Illustrative profile · figures read live</small><Link prefetch={false} href={row.href} className="grb-small-button">{row.action} →</Link></footer>
      </section>
      <section className="bg-card bg-earn-directory" aria-labelledby="pf-directory-title">
        <header><h2 id="pf-directory-title">Positions</h2><span className="bg-pf-total-line">{reads ? <>Total <b>{formatUsdRounded(total)}</b></> : "Reading…"}</span></header>
        <ul>{list.map((item, at) => <li key={item.id} style={{ animationDelay: `${(0.04 * at).toFixed(2)}s` }}>
          <button type="button" className={`bg-earn-row${item.id === row.id ? " is-chosen" : ""}${item.valueMicros !== null && item.valueMicros <= 0n ? " is-zero" : ""}`} aria-pressed={item.id === row.id} onClick={() => { setPicked(item.id); if (window.matchMedia("(max-width: 960px)").matches) document.querySelector(".bg-earn-detail")?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>
            <svg viewBox="0 0 240 120" aria-hidden="true"><path className="bg-tile-line" d={item.line} /></svg>
            <span><b>{item.name}</b><small>{item.kind} · {item.what}</small></span>
            <strong>{reads || item.id === "stocks" ? usd(item.valueMicros) : ""}</strong>
            <i className={`bg-dot is-${item.valueMicros !== null && item.valueMicros > 0n ? "live" : "off"}`} aria-hidden="true" />
            <svg className="bg-earn-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3 L11 8 L6 13" /></svg>
          </button>
        </li>)}</ul>
      </section>
    </div>
    <div className="bg-card bg-earn-groups">
      <section className="bg-earn-group" aria-label="Wallet">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7 H19 V19 H3 Z M3 7 L15 3 V7 M15 13 H19" /></svg>
        <span><b>{watching ? "Viewing" : "Your wallet"}</b><small><code title={owner}>{owner.slice(0, 6)}…{owner.slice(-4)}</code></small></span>
        <span className="bg-earn-members"><button type="button" onClick={onViewAnother}>{watching ? "Clear" : "View another address"}</button></span>
      </section>
      <section className="bg-earn-group" aria-label="Base Sepolia">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 A9 9 0 1 0 12.01 3 M7 12 H17" /></svg>
        <span><b>Base Sepolia</b><small>{reads?.fund ? `Block ${reads.fund.block.toLocaleString("en-US")}` : "Reading…"}</small></span>
        <span className="bg-earn-members"><small>Demo funds</small></span>
      </section>
      <section className="bg-earn-group" aria-label="Base mainnet">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 A9 9 0 1 0 12.01 3 M12 7 V17 M7 12 H17" /></svg>
        <span><b>Base mainnet</b><small>{stocks.block ? `Block ${stocks.block.toLocaleString("en-US")}` : "Reading…"}</small></span>
        <span className="bg-earn-members"><small>Read only</small></span>
      </section>
    </div>
  </>;
}

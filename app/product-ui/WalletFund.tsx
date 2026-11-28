"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatUsdMicros, formatUsdRounded } from "@/lib/nav-display";
import { shortTime } from "@/lib/product-market";
import { DEMO_ORDER_EVENT, formatShares } from "@/lib/demo/format";
import { FUND_DEPLOYMENT, dollarsFor, fundErrorMessage, fundExplorer, readFundAccount, type FundAccount } from "@/lib/stocks/fund";
import { formatWadPercent, lendingPosition, readLending, type LendingAccount, type LendingMarket } from "@/lib/stocks/lending";
import { formatSharePpm, liquidityPosition, readLiquidity, type LiquidityAccount, type PoolLiquidity } from "@/lib/stocks/liquidity";
import { Icon, Skeleton } from "./Icons";
import { BasketTable, useRecordComposition } from "./Basket";
import { LoanHealth } from "./Lending";

/**
 * MAG7 held by an address on Base Sepolia, read from the fund contract, with any MAG7 it has
 * posted as collateral in the lending market and the loan against it, and its liquidity in the
 * MAG7/dUSD pool. Read-only.
 */
export function WalletFundPosition({ address }: { address: string }) {
  const { composition } = useRecordComposition();
  const [snapshot, setSnapshot] = useState<{
    owner: string; account: FundAccount; lending: { market: LendingMarket; account: LendingAccount | null } | null; liquidity: { pool: PoolLiquidity; account: LiquidityAccount | null } | null;
  } | null>(null);
  const [failure, setFailure] = useState<{ owner: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const owner = address;
    // The lending and pool reads are extra: without them the wallet's own MAG7 still shows.
    const load = () => Promise.all([readFundAccount(owner), readLending(owner).catch(() => null), readLiquidity(owner).catch(() => null)])
      .then(([account, lending, liquidity]) => { if (!cancelled) { setSnapshot({ owner, account, lending, liquidity }); setFailure(null); } })
      .catch(error => { if (!cancelled) setFailure({ owner, message: fundErrorMessage(error) }); });
    void load();
    window.addEventListener(DEMO_ORDER_EVENT, load);
    return () => { cancelled = true; window.removeEventListener(DEMO_ORDER_EVENT, load); };
  }, [address, attempt]);

  const account = snapshot?.owner === address ? snapshot.account : null;
  const lending = snapshot?.owner === address ? snapshot.lending : null;
  const error = failure?.owner === address ? failure.message : null;
  const nav = account?.nav.navMicros ?? null;
  const shares = account?.sharesMicros ?? 0n;
  const value = nav !== null ? dollarsFor(shares, nav) : null;
  const loan = lending?.account ?? null;
  const collateral = loan?.collateralMicros ?? 0n;
  const debt = loan?.debtMicros ?? 0n;
  const position = loan && lending && nav !== null ? lendingPosition(collateral, debt, nav, lending.market.cashMicros) : null;
  const liquidity = snapshot?.owner === address ? snapshot.liquidity : null;
  const lp = liquidity?.account?.lpMicros ?? 0n;
  const pooled = liquidity && lp > 0n ? liquidityPosition(lp, liquidity.pool, nav) : null;
  // Collateral is still this wallet's MAG7: it comes back when the loan is repaid. So is the MAG7 its
  // LP tokens claim from the pool.
  const owned = shares + collateral + (pooled?.sharesMicros ?? 0n);
  const places = [shares > 0n && "in this wallet", collateral > 0n && "posted as collateral", pooled && "in the pool"].filter(Boolean) as string[];

  return <section className="grb-wallet-holdings" aria-labelledby="wallet-mag7-title" aria-live="polite">
    <header className="grb-section-heading"><h2 id="wallet-mag7-title">MAG7 in this wallet</h2><span>{account ? `Block ${account.block.toLocaleString("en-US")} · Base Sepolia` : error ? "Not read" : "Reading…"}</span></header>
    {error ? <div className="grb-data-notice" role="status"><Icon name="info" /><span>{error}</span><button onClick={() => setAttempt(count => count + 1)}>Try again</button></div>
      : !account ? <div className="grb-position-table is-loading" role="status"><span className="grb-sr-only">Reading MAG7 and demo dollars on Base Sepolia…</span><div className="grb-position-row" aria-hidden="true"><div className="grb-position-name"><Skeleton className="is-symbol" /><div><Skeleton width={120} /><Skeleton width={90} /></div></div>{[0, 1, 2].map(item => <div key={item}><Skeleton width={80} /><Skeleton width={60} /></div>)}</div></div>
      : <>
        <div className="grb-position-table">
          <div className="grb-position-row is-head"><span>Basket</span><span>Shares</span><span>Value</span><span>Demo dollars</span><span>Actions</span></div>
          {owned === 0n ? <p className="grb-empty-note">This wallet holds no MAG7 yet{account.dollarsMicros > 0n ? `, and has ${formatUsdMicros(account.dollarsMicros, 2)} in demo dollars to invest` : ""}.</p> : (shares > 0n || account.dollarsMicros > 0n) && <div className="grb-position-row">
            <div className="grb-position-name"><span className="grb-mini-monogram">G</span><div><b>Magnificent 7 Basket</b><small>MAG7 · in your wallet</small></div></div>
            <div><span className="grb-mobile-label">Shares</span><b>{formatShares(shares)}</b><small>{nav !== null ? `${formatUsdMicros(nav, 4)} / share` : ""}</small></div>
            <div><span className="grb-mobile-label">Value</span><b>{value === null ? "—" : formatUsdRounded(value)}</b><small>{account.nav.navMicros !== null ? `NAV of ${shortTime(account.nav.effectiveAt)}` : account.nav.reason}</small></div>
            <div><span className="grb-mobile-label">Demo dollars</span><b>{formatUsdMicros(account.dollarsMicros, 2)}</b><small>dUSD, no value</small></div>
            <div className="grb-position-actions"><Link className="grb-small-button" prefetch={false} href="/products/mag7#investment">Buy</Link><Link className="grb-small-button" prefetch={false} href="/products/mag7#investment">Sell</Link></div>
          </div>}
          {collateral > 0n && <div className="grb-position-row">
            <div className="grb-position-name"><span className="grb-mini-monogram">G</span><div><b>Magnificent 7 Basket</b><small>MAG7 · collateral in the lending market</small></div></div>
            <div><span className="grb-mobile-label">Shares</span><b>{formatShares(collateral)}</b><small>{nav !== null ? `${formatUsdMicros(nav, 4)} / share` : ""}</small></div>
            <div><span className="grb-mobile-label">Value</span><b>{position ? formatUsdRounded(position.valueMicros) : "—"}</b><small>{position ? `Borrow limit ${formatUsdMicros(position.borrowLimitMicros, 2)}` : ""}</small></div>
            <div><span className="grb-mobile-label">Loan</span><b>{formatUsdMicros(debt, 2)}</b><small>{debt > 0n && position ? `borrowed · ${formatWadPercent(position.loanToValueWad)} of its value, liquidated above 65%` : "No loan"}</small>{debt > 0n && position && <LoanHealth loanToValueWad={position.loanToValueWad} compact />}</div>
            <div className="grb-position-actions"><Link className="grb-small-button" prefetch={false} href="/borrow">Manage</Link></div>
          </div>}
          {pooled && <div className="grb-position-row">
            <div className="grb-position-name"><span className="grb-mini-monogram">G</span><div><b>MAG7 / dUSD pool</b><small>{formatShares(lp)} MAG7-LP · {formatSharePpm(pooled.sharePpm, true)} of the pool</small></div></div>
            <div><span className="grb-mobile-label">Shares</span><b>{formatShares(pooled.sharesMicros)}</b><small>MAG7 in the pool</small></div>
            <div><span className="grb-mobile-label">Value</span><b>{nav === null ? "—" : formatUsdRounded(dollarsFor(pooled.sharesMicros, nav))}</b><small>{nav !== null ? "The MAG7, at the NAV" : ""}</small></div>
            <div><span className="grb-mobile-label">Demo dollars</span><b>{formatUsdMicros(pooled.dollarsMicros, 2)}</b><small>dUSD in the pool</small></div>
            <div className="grb-position-actions"><Link className="grb-small-button" prefetch={false} href="/pools#provide">Manage</Link></div>
          </div>}
        </div>
        {loan && loan.suppliedMicros > 0n && lending && <p className="grb-caption">This wallet also lends {formatUsdMicros(loan.suppliedMicros, 2)} of demo dollars in the lending market, at a supply rate of {formatWadPercent(lending.market.supplyRateWad)} a year now. <Link prefetch={false} href="/borrow">Manage lending</Link></p>}
        {owned > 0n && composition && <div className="grb-inside-table">
          <BasketTable composition={composition} sharesMicros={owned} label={`The MAG7 ${places.length > 1 ? `${places.slice(0, -1).join(", ")} and ${places.at(-1)}` : places[0] ?? "in this wallet"}, looked through to each tokenized stock`} chart />
        </div>}
        <p className="grb-caption">{owned === 0n ? <>Invest from your wallet on the <Link prefetch={false} href="/products/mag7#investment">MAG7 page</Link>. </> : null}Every order is a transaction on Base Sepolia. <a href={fundExplorer.address(address)} target="_blank" rel="noreferrer">See this wallet’s transactions on Basescan<span className="grb-sr-only"> (opens in a new tab)</span></a>, or the <a href={fundExplorer.token(FUND_DEPLOYMENT.fund)} target="_blank" rel="noreferrer">MAG7 token<span className="grb-sr-only"> (opens in a new tab)</span></a>.</p>
      </>}
  </section>;
}

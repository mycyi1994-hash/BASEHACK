"use client";

import { useEffect, useMemo, useState } from "react";
import { PortfolioBoard } from "./PortfolioBoard";
import { parseComposition } from "@/lib/stocks/proof";
import { readBalances, tokenExplorerUrl, STOCK_TOKENS, type WalletBalances } from "@/lib/stocks/mainnet";
import { CTOKEN_DECIMALS } from "@/lib/stocks/constituents";
import { buildStatement, formatUnits, valueWallet } from "@/lib/stocks/wallet";
import { formatUsdMicros } from "@/lib/nav-display";
import { shortTime } from "@/lib/product-market";
import { useMarket } from "./MarketProvider";
import { useWalletAccount } from "./WalletAccount";
import { useRecordCheck } from "./useRecordCheck";
import { Icon } from "./Icons";
import { PageGuide } from "./ProductShell";
import { NotDeployedNotice } from "./NotDeployed";
import { isFundDeployed } from "@/lib/deployment";

const percent = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const shortAddress = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;

/** Whose holdings these are: one line once an address is set (the header already shows a connected wallet), or the ways to set one. */
function AddressBar() {
  const { address, source, busy, message, connect, watch, clearWatch } = useWalletAccount();
  const [input, setInput] = useState("");
  if (address) return <p className="grb-wallet-inline bg-pf-address"><i aria-hidden="true" />{source === "watch" ? "Viewing" : "Your wallet"} <code title={address}>{shortAddress(address)}</code><button type="button" className="grb-text-button" onClick={() => { clearWatch(); setInput(""); }}>{source === "watch" ? "Clear" : "View another address"}</button></p>;
  return <section className="bg-card bg-pf-empty" aria-labelledby="wallet-title">
    <svg className="bg-pf-art" viewBox="0 0 160 160" aria-hidden="true">{EMPTY_RING.map((arc, index) => <path key={index} className="bg-pf-arc" pathLength={1} d={arc} style={{ animationDelay: `${(0.1 * index).toFixed(1)}s` }} />)}</svg>
    <h2 id="wallet-title">Your wallet</h2>
    <button type="button" className="grb-button" disabled={busy} onClick={() => void connect()}><Icon name="wallet" size={17} />{busy ? "Connecting…" : "Connect wallet"}</button>
    <form className="grb-wallet-form" onSubmit={event => { event.preventDefault(); watch(input); }}><label htmlFor="portfolio-address">Or view any public address</label><div><input id="portfolio-address" value={input} onChange={event => setInput(event.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" /><button type="submit" className="grb-small-button">View</button></div></form>
    <p role="status" className="grb-wallet-message">{message}</p>
    <p className="grb-caption">Connecting lets you view your holdings. It does not request a payment or signature.</p>
  </section>;
}

/** Seven arcs of a ring with gaps: the seven stocks a wallet can hold, drawn empty until an address is set. */
const EMPTY_RING = Array.from({ length: 7 }, (_, index) => {
  const gap = 0.16, start = (index / 7) * 2 * Math.PI + gap / 2 - Math.PI / 2, end = ((index + 1) / 7) * 2 * Math.PI - gap / 2 - Math.PI / 2;
  const point = (angle: number) => `${(80 + 60 * Math.cos(angle)).toFixed(2)} ${(80 + 60 * Math.sin(angle)).toFixed(2)}`;
  return `M${point(start)} A60 60 0 0 1 ${point(end)}`;
});

/** A stock's share of the wallet as a bar, with a tick at its weight in MAG7. */
function WeightBar({ bps, model }: { bps: number | null; model: number }) {
  // 40% of the wallet fills the bar; MAG7 weights sit near 14%.
  const scale = (value: number) => `${Math.min(100, value / 40).toFixed(2)}%`;
  return <span className="bg-pf-bar" aria-hidden="true"><i style={{ width: bps === null ? "0%" : scale(bps) }} /><b style={{ left: scale(model) }} /></span>;
}

export default function WalletPortfolio() {
  const { data, error } = useMarket();
  const { checks, state } = useRecordCheck(data, error);
  const { address, source, clearWatch } = useWalletAccount();
  const [balances, setBalances] = useState<{ owner: string; value: WalletBalances } | null>(null);
  const [readError, setReadError] = useState<{ owner: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const verifiedCanonical = state === "matched" ? checks?.canonical ?? null : null;
  const composition = useMemo(() => {
    if (!verifiedCanonical) return null;
    try { return parseComposition(verifiedCanonical); } catch { return null; }
  }, [verifiedCanonical]);
  const record = checks?.record?.effectiveAt ? checks.record : null;
  const transactionHash = record ? [data?.latest?.publication, ...(data?.history ?? [])].find(entry => entry?.holdingsHash.toLowerCase() === record.holdingsHash.toLowerCase())?.txHash ?? null : null;

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    void readBalances(address).then(value => { if (!cancelled) { setBalances({ owner: address, value }); setReadError(null); } }).catch(reason => { if (!cancelled) setReadError({ owner: address, message: reason instanceof Error ? reason.message : "Balances could not be read." }); });
    return () => { cancelled = true; };
  }, [address, attempt]);

  const current = balances?.owner === address ? balances.value : null;
  const failure = readError?.owner === address ? readError.message : null;
  const valuation = useMemo(() => {
    if (!current || !composition) return null;
    try { return valueWallet(current, composition); } catch { return null; }
  }, [current, composition]);

  function downloadStatement() {
    if (!current || !valuation || !record) return;
    const statement = buildStatement(current, valuation, { effectiveAt: record.effectiveAt!, holdingsHash: record.holdingsHash, transactionHash }, new Date());
    const url = URL.createObjectURL(new Blob([JSON.stringify(statement, null, 2)], { type: "application/json" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `tokenized-stocks-valuation-${current.owner.slice(0, 8)}-block-${current.blockNumber}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  const priceNote = state === "matched" && record ? `Prices from the ${shortTime(record.effectiveAt)} record, verified in your browser` : state === "failed" || state === "unavailable" ? "The price record could not be verified, so nothing is valued." : "Checking prices for your holdings…";

  return <div className="bg-pf">
    <header className="bg-earn-head"><h1 className="bg-earn-title">Portfolio</h1>{address && <PageGuide />}</header>
    {!address && <PageGuide />}
    {!address && <AddressBar />}
    {address && (isFundDeployed() ? <PortfolioBoard address={address} watching={source === "watch"} onViewAnother={clearWatch}
      stocks={{ valueMicros: valuation ? BigInt(valuation.totalMicros) : null, held: valuation ? valuation.rows.filter(row => row.units !== "0").length : 0, total: STOCK_TOKENS.length, block: current?.blockNumber ?? null }} /> : <NotDeployedNotice what="MAG7" />)}
    {address && <section className="bg-card grb-wallet-holdings bg-pf-holdings" aria-labelledby="holdings-title" aria-live="polite"><header className="grb-section-heading"><h2 id="holdings-title">Tokenized stock holdings</h2><span>{current ? `Block ${current.blockNumber.toLocaleString("en-US")} · ${shortTime(current.blockTime)} · Base mainnet` : failure ? "Not read" : "Reading balances…"}</span></header>
      {failure ? <div className="grb-data-notice" role="status"><Icon name="info" /><span>{failure}</span><button onClick={() => setAttempt(value => value + 1)}>Try again</button></div>
        : !current ? <p className="grb-caption">Reading the {STOCK_TOKENS.length} token balances on Base mainnet at the latest block…</p>
        : !valuation ? <p className="grb-caption">{priceNote}</p>
        : valuation.rows.every(row => row.units === "0") ? <>
          <p className="bg-pf-none"><b>None in this wallet.</b> These are the seven stocks MAG7 holds. {priceNote}.</p>
          <ul className="bg-pf-stocks is-reference">{valuation.rows.map((row, index) => <li key={row.symbol} style={{ animationDelay: `${(0.04 * index).toFixed(2)}s` }}>
            <a href={tokenExplorerUrl(row.address)} target="_blank" rel="noreferrer" className="bg-pf-symbol">{row.symbol}<span className="grb-sr-only"> (opens in a new tab)</span></a>
            <strong>{formatUsdMicros(row.priceMicros, 2)}</strong>
            <span className="bg-pf-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, row.modelWeightBps / 20).toFixed(2)}%` }} /></span>
            <small>{percent(row.modelWeightBps)} <span>of MAG7</span></small>
          </li>)}</ul></>
        : <>
          <div className="bg-pf-total"><div><span>Value of the {STOCK_TOKENS.length} tokenized stocks</span><strong>{formatUsdMicros(valuation.totalMicros, 2)}</strong><small>{priceNote}</small></div><button type="button" className="grb-small-button" onClick={downloadStatement}><Icon name="download" size={16} />Download statement</button></div>
          <ul className="bg-pf-stocks">{valuation.rows.map(row => {
            const bps = BigInt(valuation.totalMicros) === 0n ? null : row.weightBps;
            return <li key={row.symbol} className={row.units === "0" ? "is-empty" : undefined}>
              <a href={tokenExplorerUrl(row.address)} target="_blank" rel="noreferrer" className="bg-pf-symbol">{row.symbol}<span className="grb-sr-only"> (opens in a new tab)</span></a>
              <strong>{formatUsdMicros(row.valueMicros, 2)}</strong>
              <WeightBar bps={bps} model={row.modelWeightBps} />
              <small>{bps === null ? "—" : percent(bps)} <span>· MAG7 {percent(row.modelWeightBps)}</span></small>
            </li>;
          })}</ul>
          <details className="bg-pf-table"><summary>Table</summary><div className="grb-data-table-scroll"><table className="grb-table"><thead><tr><th>Asset</th><th>Balance</th><th>Price</th><th>Value</th><th>Weight</th><th>MAG7 weight</th></tr></thead><tbody>{valuation.rows.map(row => <tr key={row.symbol}><th scope="row"><a href={tokenExplorerUrl(row.address)} target="_blank" rel="noreferrer">{row.symbol} <Icon name="external" size={12} /></a></th><td>{formatUnits(row.units, 6, CTOKEN_DECIMALS)}</td><td>{formatUsdMicros(row.priceMicros, 2)}</td><td>{formatUsdMicros(row.valueMicros, 2)}</td><td>{BigInt(valuation.totalMicros) === 0n ? "—" : percent(row.weightBps)}</td><td>{percent(row.modelWeightBps)}</td></tr>)}</tbody></table></div></details>
          {BigInt(valuation.totalMicros) === 0n && <p className="grb-caption">This address holds only amounts too small to value to the cent.</p>}</>}
    </section>}
  </div>;
}

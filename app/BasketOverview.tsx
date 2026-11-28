"use client";

import { useEffect, useState } from "react";
import { XSTOCKS_CONSTITUENTS } from "@/lib/xstocks/basket";
import { formatUsdMicros } from "@/lib/nav-display";
import { formatRecordTime } from "@/lib/nav-status";
import { StockMark } from "./DesignElements";

type Snapshot = { latest: { status: string; composition: { asOf: string; holdings: Array<{ symbol: string; weightBps: number; priceMicros: string; valueMicros: string }> } | null } | null };

export default function BasketOverview() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState("AAPLc");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/xstocks", { cache: "no-store", signal: controller.signal })
      .then(async response => { if (!response.ok) throw new Error("Unavailable"); return response.json() as Promise<Snapshot>; })
      .then(value => { setData(value); setError(false); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [attempt]);
  const composition = data?.latest?.composition;
  const total = composition?.holdings.reduce((sum, holding) => sum + BigInt(holding.valueMicros), 0n);
  const active = composition?.holdings.find(holding => holding.symbol === selected);
  return <section className="basket-overview" id="ustx-basket" aria-labelledby="ustx-basket-title">
    <header><div><h2 id="ustx-basket-title">What makes up one model share?</h2><p>Select a holding to inspect its contribution. Prices come from Coinbase’s Chainlink NAV feeds on Base mainnet.</p></div></header>
    <div className="basket-overview-facts"><span><b>{XSTOCKS_CONSTITUENTS.length} tokenized stocks</b>US technology companies</span><span><b>Equal weight at fixing</b>Weights drift as prices change</span><span><b>Quarterly review</b>Token units are re-fixed</span></div>
    <div className="proof-table-wrap"><table className="proof-table"><thead><tr><th scope="col">Token</th><th scope="col">Weight at fixing</th><th scope="col">Token price / USD</th><th scope="col">Value per model share</th></tr></thead><tbody>{XSTOCKS_CONSTITUENTS.map(item => {
      const holding = composition?.holdings.find(row => row.symbol === item.symbol);
      return <tr key={item.symbol} className={selected === item.symbol ? "holding-selected" : undefined}><th scope="row"><button className="basket-token holding-select" type="button" aria-pressed={selected === item.symbol} onClick={() => setSelected(item.symbol)}><StockMark symbol={item.symbol} /><span>{item.symbol}<small>{item.name}</small></span></button></th><td>{holding ? `${(holding.weightBps / 100).toFixed(2)}%` : "—"}</td><td>{holding ? formatUsdMicros(holding.priceMicros, 4) : "—"}</td><td>{holding ? formatUsdMicros(holding.valueMicros, 4) : "—"}</td></tr>;
    })}</tbody></table></div>
    <p className="basket-snapshot-note" role="status">{error ? "Price snapshot unavailable. " : composition ? `Price snapshot: ${formatRecordTime(composition.asOf)}. ` : data ? "Awaiting a priced composition. " : "Loading the price snapshot. "}This is a pricing snapshot; Proof of NAV checks the separately published testnet record.{error && <button type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button>}</p>
    <div className="basket-contribution" role="status"><div><span>{selected} contribution per model share</span><strong key={selected}>{active ? formatUsdMicros(active.valueMicros, 4) : "—"}</strong></div><div><span>Sum of all holdings</span><strong>{total !== undefined ? formatUsdMicros(total.toString(), 4) : "—"}</strong></div><p>These values belong to the pricing snapshot above. The published report may use an earlier snapshot.</p></div>
    <footer><div><h3>Does the published report match?</h3><p>Compare the published calculation and document with the Base Sepolia record.</p></div><a className="button is-primary" href="/proof">Verify this basket</a></footer>
  </section>;
}

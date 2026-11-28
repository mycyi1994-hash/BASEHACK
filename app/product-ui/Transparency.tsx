"use client";

import Link from "next/link";
import { PROOF_DEPLOYMENT } from "@/lib/stocks/proof";
import { NOT_DEPLOYED, explorerUrlOf } from "@/lib/deployment";
import { shortTime } from "@/lib/product-market";
import { formatUsdMicros } from "@/lib/nav-display";
import { formatSharesShort } from "@/lib/demo/format";
import { useMarket } from "./MarketProvider";
import { delayText, useNavDelay } from "./NavDelay";
import { Icon, Skeleton } from "./Icons";
import { DataState } from "./ProductScreens";
import Holdings from "./Holdings";
import { useRecordCheck } from "./useRecordCheck";
import { usePoolCheck } from "./PoolCheck";
import ChainlinkCheck from "./ChainlinkCheck";
import { DexNavGaugeView } from "./DexNavGauge";
import { PriceConfidenceView } from "./PriceConfidence";
import { PageGuide } from "./ProductShell";

// Proof of NAV for customers, in the manner of an exchange's proof-of-reserves page: the result,
// how a price is made, the holdings and the records. The technical checks live on /developers.

const txUrl = (hash: string | null | undefined) => hash && /^0x[0-9a-f]{64}$/i.test(hash) ? `${PROOF_DEPLOYMENT.explorerUrl}/tx/${hash}` : null;
const registryUrl = explorerUrlOf("registry");
const tokenUrl = explorerUrlOf("fund", "token");

function ExplorerLink({ href }: { href: string }) {
  return <a className="grb-inline-tx" href={href} target="_blank" rel="noreferrer">Basescan<Icon name="external" size={12} /><span className="grb-sr-only"> (opens in a new tab)</span></a>;
}

export default function Transparency() {
  const delay = useNavDelay();
  const { data, error, loading, reload, now } = useMarket();
  const { checks, state } = useRecordCheck(data, error);
  const record = checks?.record;
  const composition = checks?.composition ?? null;
  const poolCheck = usePoolCheck(composition);
  const current = record?.effectiveAt ? [data?.latest?.publication, ...(data?.history ?? [])].find(entry => entry?.holdingsHash.toLowerCase() === record.holdingsHash.toLowerCase()) : null;
  const tx = txUrl(current?.txHash);
  const shares = record?.effectiveAt && /^\d+$/.test(record.sharesOutstandingMicros ?? "") ? record.sharesOutstandingMicros : null;
  const records = (data?.history ?? []).filter(entry => entry.status === "confirmed").slice(0, 8);
  // While this browser reads the record (about three seconds), placeholders rather than "unavailable".
  const reading = state === "loading" && !record?.effectiveAt;
  const wait = (width: number) => reading ? <Skeleton width={width} /> : "—";
  return <><Link className="grb-breadcrumb" prefetch={false} href="/products/mag7"><Icon name="back" size={16} />Magnificent 7 Basket</Link><div className="grb-page-heading"><div><h1>Transparency</h1><p>See where the MAG7 price comes from and how it compares.</p></div></div><PageGuide /><DataState />
    <PriceConfidenceView checks={checks} state={state} pools={poolCheck} now={now} onRefresh={reload} />
    <ChainlinkCheck composition={composition} />
    <DexNavGaugeView composition={composition} />
    <div className="grb-transparency-layout"><section className="grb-transparency-composition" id="proof-holdings"><Holdings composition={composition} loading={loading} /></section><aside className="grb-record-aside" id="proof-record"><h2>Latest record</h2><dl className="grb-facts" aria-busy={reading}>
      <div><dt>NAV per share</dt><dd>{record?.effectiveAt ? formatUsdMicros(record.navPerShareMicros, 4) : wait(84)}</dd></div>
      <div><dt>Prices as of</dt><dd>{reading ? wait(112) : shortTime(record?.effectiveAt)}</dd></div>
      {delay ? <div><dt>Valid for orders and loans</dt><dd>Expired {delayText(delay.lateMs - 3_600_000)} ago: orders and loans wait for the next record</dd></div>
        : <div><dt>Valid for orders and loans until</dt><dd>{record?.effectiveAt ? shortTime(new Date(Date.parse(record.effectiveAt) + 3_600_000).toISOString()) : wait(112)}</dd></div>}
      <div><dt>Shares outstanding</dt><dd>{shares ? `${formatSharesShort(shares)} MAG7` : wait(96)}</dd></div>
      <div><dt>Prices</dt><dd>Coinbase Chainlink NAV feeds on Base</dd></div>
      <div><dt>Network</dt><dd>Base Sepolia</dd></div>
      <div><dt>Transaction</dt><dd>{tx ? <ExplorerLink href={tx} /> : wait(96)}</dd></div>
      <div><dt>Price history on {PROOF_DEPLOYMENT.name}</dt><dd>{registryUrl ? <ExplorerLink href={registryUrl} /> : NOT_DEPLOYED}</dd></div>
      <div><dt>MAG7 token</dt><dd>{tokenUrl ? <ExplorerLink href={tokenUrl} /> : NOT_DEPLOYED}</dd></div>
    </dl></aside></div>
    <section className="grb-proof-history" aria-labelledby="history-title"><header className="grb-section-heading"><h2 id="history-title">Recent records</h2><span>{delay ? `Normally every five minutes; the latest is ${delayText(delay.lateMs)} old` : "A new record every five minutes"}</span></header><div className="grb-data-table-scroll"><table className="grb-table"><thead><tr><th>Time</th><th>NAV per share</th><th>Transaction</th></tr></thead><tbody>{records.map(entry => { const link = txUrl(entry.txHash); return <tr key={entry.holdingsHash}><th scope="row">{shortTime(entry.asOf)}</th><td>{formatUsdMicros(entry.navPerShareMicros, 4)}</td><td>{link ? <ExplorerLink href={link} /> : "—"}</td></tr>; })}</tbody></table>{!records.length && <p className="grb-caption">{loading ? "Loading records…" : "No recent records are available."}</p>}</div></section>
    <div className="grb-terms-links"><Link href="/methodology" prefetch={false}>How MAG7 is priced <Icon name="arrow" size={16} /></Link><Link href="/limitations" prefetch={false}>Risks and limitations <Icon name="arrow" size={16} /></Link></div>
  </>;
}

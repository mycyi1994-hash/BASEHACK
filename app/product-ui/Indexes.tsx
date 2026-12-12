"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { shortTime } from "@/lib/product-market";
import { mainnetDeployment, NOT_DEPLOYED_MAINNET } from "@/lib/deployment";
import { INDEX_UNIVERSE } from "@/lib/stocks/index-universe";
import {
  INDEX_FEED_MAX_AGE_MS, INDEX_MAX_CONSTITUENTS, baseAddressUrl, createIndexCall, equalSplit, labelProblem, previewIndex, readIndex, readUniversePrices, selectionProblem,
  type IndexDetail, type IndexPreview, type IndexSummary,
} from "@/lib/stocks/index-builder";
import type { ChainlinkPrices } from "@/lib/stocks/chainlink-prices";
import { AssetMark, Icon, Skeleton } from "./Icons";
import { PageGuide } from "./ProductShell";
import { useWalletAccount } from "./WalletAccount";
import { TransactGate, RegionNotice, useRegionBlocked } from "./Eligibility";
import { BASE_WALLET_CHAIN, sendFromWalletOnBase, switchToBase, useWalletChain } from "./WalletInvest";
import { OneClickBuy } from "./OneClickBuy";
import type { LegTarget } from "@/lib/oneclick/route";

// Build-your-own indexes of Coinbase tokenized stocks on Base (lib/stocks/index-builder.ts). The
// builder reads every feed live from Base mainnet; the factory and the indexes are read while the
// factory is pinned, and say they are not deployed while it is not.

/** "$100.00000022" from an 8-decimal amount; `digits` decimals, truncated. */
export function usd8(value: bigint | string, digits = 2): string {
  const amount = BigInt(value);
  const whole = amount / 100_000_000n;
  const fraction = (amount % 100_000_000n).toString().padStart(8, "0").slice(0, digits);
  return `$${whole.toLocaleString("en-US")}${digits > 0 ? `.${fraction}` : ""}`;
}
/** Units per share, 18 decimals, to six significant decimals. */
function units(value: bigint | string): string {
  const amount = BigInt(value);
  const whole = amount / 10n ** 18n;
  return `${whole.toLocaleString("en-US")}.${(amount % 10n ** 18n).toString().padStart(18, "0").slice(0, 6)}`;
}
/** "Index factory not deployed on Base yet" */
const FACTORY_MISSING = `Index factory ${NOT_DEPLOYED_MAINNET.replace(/^N/, "n")}`;
const percentText = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const shortAddress = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
const parsePercent = (text: string): number | null => /^\d{1,3}(\.\d{0,2})?$/.test(text.trim()) ? Math.round(Number(text.trim()) * 100) : null;

function ExplorerLink({ href, children = "Basescan" }: { href: string; children?: string }) {
  return <a className="grb-inline-tx" href={href} target="_blank" rel="noreferrer">{children}<Icon name="external" size={12} /><span className="grb-sr-only"> (opens in a new tab)</span></a>;
}

/** The universe's feeds, read from Base mainnet now and every minute while the tab is visible. */
function useUniversePrices() {
  const [state, setState] = useState<{ read: ChainlinkPrices | null; error: string | null; readAt: number | null; busy: boolean }>({ read: null, error: null, readAt: null, busy: true });
  const load = useCallback(() => {
    queueMicrotask(() => setState(previous => ({ ...previous, busy: true })));
    readUniversePrices()
      .then(read => setState({ read, error: null, readAt: Date.now(), busy: false }))
      .catch(reason => setState(previous => ({ ...previous, error: reason instanceof Error ? reason.message : "The feeds could not be read.", busy: false })));
  }, []);
  useEffect(() => {
    load();
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 60_000);
    return () => window.clearInterval(timer);
  }, [load]);
  return { ...state, reload: load };
}

type Pick = { symbol: string; percent: string };

function PriceState({ read, error, readAt, busy, onReload }: { read: ChainlinkPrices | null; error: string | null; readAt: number | null; busy: boolean; onReload: () => void }) {
  const stale = read && error;
  return <p className={`grb-index-state${read && !error ? " is-live" : ""}`} role="status">
    <span className={`grb-status ${read && !error ? "is-positive" : "is-waiting"}`}><i />{read && !error ? "Live" : stale ? "Stale" : busy ? "Reading" : "Unavailable"}</span>
    {read ? <> Coinbase NAV feeds read on Base at block {read.blockNumber.toLocaleString("en-US")} ({shortTime(read.blockTime)}){stale ? `; the latest read failed (${error}), so these are from ${readAt ? shortTime(new Date(readAt).toISOString()) : "earlier"}` : ""}.</>
      : error ? <> The NAV feeds on Base could not be read: {error}</> : <> Reading the NAV feeds on Base…</>}
    <button type="button" className="grb-small-button" disabled={busy} onClick={onReload}><Icon name="refresh" size={15} />{busy ? "Reading…" : "Refresh"}</button>
  </p>;
}

function CreateAction({ name, symbol, picks, blocked: problem, preview }: { name: string; symbol: string; picks: { symbol: string; weightBps: number }[]; blocked: string | null; preview: IndexPreview | null }) {
  const factory = mainnetDeployment().indexFactory;
  const { address, provider, busy, connect } = useWalletAccount();
  const regionBlocked = useRegionBlocked();
  const chain = useWalletChain(provider, address);
  const [result, setResult] = useState<{ state: "sending" | "sent" | "failed"; text: string; hash?: string } | null>(null);
  if (!factory) return <div className="grb-data-notice" role="status"><Icon name="info" /><span>{FACTORY_MISSING}. The preview above uses live prices; creating an index waits for the factory to be deployed on Base.</span></div>;
  if (regionBlocked) return <RegionNotice />;
  if (!address || !provider) return <button type="button" className="grb-button" disabled={busy} onClick={() => void connect()}><Icon name="wallet" size={17} />{busy ? "Connecting…" : "Connect wallet to create"}</button>;
  if (chain !== BASE_WALLET_CHAIN.chainId) return <button type="button" className="grb-button" onClick={() => void switchToBase(provider).catch(() => setResult({ state: "failed", text: "The wallet did not switch to Base." }))}>Switch wallet to Base</button>;
  const stale = preview?.stale.length ? `${preview.stale.join(", ")} ${preview.stale.length === 1 ? "is" : "are"} older than 24 h 15 min (US market closed); the factory refuses until the next update.` : null;
  const why = problem ?? stale;
  async function create() {
    setResult({ state: "sending", text: "Confirm in your wallet…" });
    try {
      const hash = await sendFromWalletOnBase(provider!, address, createIndexCall(name, symbol, picks));
      setResult({ state: "sent", text: "Sent to Base. Your index appears below once it is mined.", hash });
    } catch (error) {
      setResult({ state: "failed", text: error instanceof Error ? error.message : "The transaction was not sent." });
    }
  }
  return <TransactGate address={address}>
    <button type="button" className="grb-button" disabled={Boolean(why) || result?.state === "sending"} onClick={() => void create()}>Create on Base</button>
    <p className="grb-caption" role="status">{why ?? result?.text ?? "Your wallet pays Base gas (about 1.2–1.9 million gas). No tokens are bought or held: the index is a price feed."}{result?.hash && <> <ExplorerLink href={`https://basescan.org/tx/${result.hash}`} /></>}</p>
  </TransactGate>;
}

function IndexList() {
  const factoryPinned = mainnetDeployment().indexFactory !== null;
  // With no factory pinned the API can only answer 503 not_deployed: say so from the pin, without a failed request.
  const [state, setState] = useState<{ indexes: IndexSummary[]; total: number; readAt: string } | { error: string; notDeployed: boolean } | null>(factoryPinned ? null : { error: `${FACTORY_MISSING}.`, notDeployed: true });
  useEffect(() => {
    if (!factoryPinned) return;
    let alive = true;
    fetch("/api/v1/indexes", { cache: "no-store" })
      .then(async response => ({ status: response.status, body: await response.json() }))
      .then(({ status, body }) => {
        if (!alive) return;
        if (status === 200) setState({ indexes: body.indexes, total: body.total, readAt: body.readAt });
        else setState({ error: body.code === "not_deployed" ? `${FACTORY_MISSING}.` : `The indexes could not be read: ${body.error ?? "unavailable"}.`, notDeployed: body.code === "not_deployed" });
      })
      .catch(() => { if (alive) setState({ error: "The indexes could not be read just now.", notDeployed: false }); });
    return () => { alive = false; };
  }, [factoryPinned]);
  return <section className={`grb-index-list${state && !("error" in state) && state.indexes.length === 0 ? " is-empty" : ""}`} aria-labelledby="indexes-title"><header className="grb-section-heading"><div><h2 id="indexes-title">Created indexes</h2><p>Every index made with the factory on Base, newest first, with its NAV now.</p></div></header>
    {!state ? <p className="grb-caption" role="status">Reading the factory on Base…</p>
      : "error" in state ? <div className="grb-data-notice" role="status"><Icon name="info" /><span>{state.error}</span></div>
      : state.indexes.length === 0 ? <p className="grb-caption">No index has been created yet.</p>
      : <div className="grb-data-table-scroll"><table className="grb-table"><thead><tr><th>Index</th><th>Stocks</th><th>NAV per share</th><th>Created</th></tr></thead><tbody>{state.indexes.map(index => <tr key={index.address}><th scope="row"><Link prefetch={false} href={`/indexes/${index.address}`}>{index.name}{index.symbol ? ` (${index.symbol})` : ""}</Link></th><td>{index.constituents}</td><td>{index.nav ? usd8(index.nav, 4) : index.status}</td><td>{shortTime(index.createdAt)}</td></tr>)}</tbody></table><p className="grb-caption">{state.total > state.indexes.length ? `The newest ${state.indexes.length} of ${state.total}. ` : ""}Read {shortTime(state.readAt)}.</p></div>}
  </section>;
}

export function IndexesScreen() {
  const prices = useUniversePrices();
  const [picks, setPicks] = useState<Pick[]>([{ symbol: "NVDAc", percent: "50" }, { symbol: "MSFTc", percent: "20" }, { symbol: "GOOGLc", percent: "15" }, { symbol: "METAc", percent: "15" }]);
  const [name, setName] = useState("AI chips and cloud");
  const [symbol, setSymbol] = useState("AICLOUD");
  const selection = useMemo(() => picks.map(pick => ({ symbol: pick.symbol, weightBps: parsePercent(pick.percent) ?? -1 })), [picks]);
  const invalidPercent = picks.find(pick => parsePercent(pick.percent) === null);
  const problem = invalidPercent ? `Enter ${invalidPercent.symbol}'s weight as a percentage with up to two decimals.` : selectionProblem(selection) ?? labelProblem(name, symbol);
  const total = selection.reduce((sum, entry) => sum + Math.max(0, entry.weightBps), 0);
  const preview = useMemo(() => {
    if (!prices.read || invalidPercent || selectionProblem(selection)) return null;
    try { return previewIndex(selection, prices.read); } catch { return null; }
  }, [prices.read, selection, invalidPercent]);
  const answerOf = (feed: string) => prices.read?.prices.find(price => price.feed === feed) ?? null;
  const toggle = (stockSymbol: string) => setPicks(current => current.some(pick => pick.symbol === stockSymbol) ? current.filter(pick => pick.symbol !== stockSymbol) : current.length >= INDEX_MAX_CONSTITUENTS ? current : [...current, { symbol: stockSymbol, percent: "0" }]);
  const splitEqually = () => setPicks(current => { const split = equalSplit(current.length); return current.map((pick, index) => ({ ...pick, percent: (split[index] / 100).toFixed(2) })); });

  return <><div className="grb-page-heading"><div><h1>Indexes</h1><p>Build your own index of Coinbase tokenized stocks and get an on-chain, Chainlink-compatible price for it on Base.</p></div></div><PageGuide />
    <section className="grb-index-builder" aria-labelledby="builder-title"><header className="grb-section-heading"><div><h2 id="builder-title">Build an index</h2><p>Pick up to ten stocks and their weights. The index starts at $100.00 a share, with units fixed from the feeds&rsquo; prices when it is created.</p></div></header>
      <PriceState {...prices} onReload={prices.reload} />
      <div className="grb-data-table-scroll"><table className="grb-table grb-index-universe"><thead><tr><th>Stock</th><th>Price now</th><th>Feed updated</th><th>Weight</th></tr></thead><tbody>
        {INDEX_UNIVERSE.map(stock => {
          const pick = picks.find(entry => entry.symbol === stock.symbol);
          const price = answerOf(stock.feed);
          const old = price && prices.read ? Date.parse(prices.read.blockTime) - Date.parse(price.updatedAt) > INDEX_FEED_MAX_AGE_MS : false;
          return <tr key={stock.symbol} className={pick ? "is-selected" : undefined}><th scope="row"><label className="grb-index-pick"><input type="checkbox" checked={Boolean(pick)} disabled={!pick && picks.length >= INDEX_MAX_CONSTITUENTS} onChange={() => toggle(stock.symbol)} /><AssetMark symbol={stock.symbol} /><span><b>{stock.symbol}</b><small>{stock.name}</small></span></label></th>
            <td>{price ? usd8(price.answer, 2) : prices.busy && !prices.read ? <Skeleton width={70} /> : "—"}</td>
            <td>{price ? <span className={old ? "grb-waiting" : undefined}>{shortTime(price.updatedAt)}{old ? " · over 24 h 15 min" : ""}</span> : "—"}</td>
            <td>{pick ? <span className="grb-index-weight"><input aria-label={`${stock.symbol} weight in percent`} inputMode="decimal" value={pick.percent} aria-invalid={parsePercent(pick.percent) === null || undefined} onChange={event => setPicks(current => current.map(entry => entry.symbol === stock.symbol ? { ...entry, percent: event.target.value } : entry))} />%</span> : <span className="grb-muted">—</span>}</td></tr>;
        })}
      </tbody></table></div>
      <div className="grb-index-controls"><p><b>Total {percentText(total)}</b> of 100% · {picks.length} of {INDEX_MAX_CONSTITUENTS} stocks</p><button type="button" className="grb-small-button" disabled={!picks.length} onClick={splitEqually}>Split equally</button></div>
      <div className="grb-index-labels"><label>Name<input value={name} maxLength={64} onChange={event => setName(event.target.value)} /></label><label>Symbol (optional)<input value={symbol} maxLength={16} onChange={event => setSymbol(event.target.value.toUpperCase())} /></label></div>
      <section className="grb-index-preview" aria-labelledby="preview-title" aria-live="polite"><h3 id="preview-title">Preview</h3>
        {problem && !(preview && labelProblem(name, symbol) === problem) ? <p className="grb-caption">{problem}</p> : null}
        {preview ? <><dl className="grb-facts"><div><dt>Index value now</dt><dd><b title={usd8(preview.nav, 8)}>{usd8(preview.nav, 2)}</b> a share</dd></div><div><dt>Prices as of</dt><dd>Block {preview.blockNumber.toLocaleString("en-US")}, {shortTime(preview.blockTime)}</dd></div><div><dt>On-chain feed</dt><dd>&ldquo;{name.trim() || "…"} / USD&rdquo;, 8 decimals</dd></div></dl>
          <div className="grb-data-table-scroll"><table className="grb-table"><thead><tr><th>Stock</th><th>Weight</th><th>Units per share</th><th>Value per share</th></tr></thead><tbody>{preview.holdings.map(holding => <tr key={holding.symbol}><th scope="row">{holding.symbol}</th><td>{percentText(holding.weightBps)}</td><td title={units(holding.unitsWad)}>{units(holding.unitsWad).slice(0, -2)}</td><td>{usd8(holding.value, 2)}</td></tr>)}</tbody></table></div>
          <p className="grb-caption">Units are fixed with the app&rsquo;s own arithmetic, which the factory repeats on chain: each feed&rsquo;s price is cut to a micro-dollar, so the value starts a few hundred-millionths of a dollar from $100. From then on the NAV moves with the feeds.</p></>
          : !problem && !prices.read ? <p className="grb-caption">{prices.error ? "No preview without the feed prices." : "Waiting for the feed prices…"}</p> : null}
        <CreateAction name={name} symbol={symbol} picks={selection} blocked={problem} preview={preview} />
      </section>
    </section>
    <IndexList />
    <p className="grb-caption">An index is a price feed computed on chain from the Coinbase NAV feeds; it holds no stocks and nothing can be bought or redeemed from it. Not investment advice.</p>
  </>;
}

/** One index, read from Base in this browser, with its NAV recomputed here from the feeds at the same block. */
/** The index's current value weights (units × feed price over the NAV), for the one-click buy. */
function indexTarget(detail: IndexDetail): LegTarget {
  const total = BigInt(detail.recomputed);
  return { kind: "index", address: detail.address, holdings: detail.constituents.map(row => ({ symbol: row.symbol, weightBps: total > 0n ? Number(BigInt(row.value) * 10_000n / total) : row.weightBps })) };
}

export function IndexDetailScreen({ address }: { address: string }) {
  const factory = mainnetDeployment().indexFactory;
  const [state, setState] = useState<{ detail: IndexDetail | null } | { error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!factory) return;
    let alive = true;
    readIndex(address).then(detail => { if (alive) setState({ detail }); }).catch(reason => { if (alive) setState({ error: reason instanceof Error ? reason.message : "The index could not be read." }); });
    return () => { alive = false; };
  }, [factory, address, attempt]);
  const valid = /^0x[0-9a-fA-F]{40}$/.test(address);
  const heading = <><Link className="grb-breadcrumb" prefetch={false} href="/indexes"><Icon name="back" size={16} />All indexes</Link><div className="grb-page-heading"><div><h1>{state && "detail" in state && state.detail ? state.detail.name : "Index"}</h1><p>{valid ? <code title={address}>{shortAddress(address)}</code> : "Not an address"} · Base</p></div>{factory && valid && <button type="button" className="grb-small-button" onClick={() => { setState(null); setAttempt(value => value + 1); }}><Icon name="refresh" size={16} />Read again</button>}</div><PageGuide /></>;
  if (!valid) return <>{heading}<div className="grb-data-notice" role="status"><Icon name="info" /><span>This is not an index address: 0x followed by 40 hexadecimal characters.</span></div></>;
  if (!factory) return <>{heading}<div className="grb-data-notice" role="status"><Icon name="info" /><span>{FACTORY_MISSING}, so no index exists to read. The constituents, units, on-chain NAV and the check in your browser appear here once it is.</span></div></>;
  if (!state) return <>{heading}<p className="grb-caption" role="status">Reading the index and its feeds on Base…</p></>;
  if ("error" in state) return <>{heading}<div className="grb-data-notice" role="status"><Icon name="info" /><span>Unavailable: {state.error}</span></div></>;
  if (!state.detail) return <>{heading}<div className="grb-data-notice" role="status"><Icon name="info" /><span>The factory made no index at this address.</span></div></>;
  const detail = state.detail;
  return <>{heading}
    <section className="grb-index-check" aria-labelledby="check-title"><h2 id="check-title">Checked in your browser</h2>
      <p className={`grb-status ${detail.matches ? "is-positive" : "is-waiting"}`}><i />{detail.matches === null ? `No NAV on chain now: ${detail.onchain.status}.` : detail.matches ? "The contract's NAV equals the NAV recomputed here from the same feed reads." : "The contract's NAV differs from the NAV recomputed here."}</p>
      <dl className="grb-facts">
        <div><dt>NAV per share (contract)</dt><dd>{detail.onchain.nav ? usd8(detail.onchain.nav, 8) : "—"}</dd></div>
        <div><dt>Recomputed here</dt><dd>{usd8(detail.recomputed, 8)}</dd></div>
        <div><dt>Oldest feed update</dt><dd>{detail.onchain.oldestUpdatedAt ? shortTime(detail.onchain.oldestUpdatedAt) : "—"}</dd></div>
        <div><dt>Read at</dt><dd>Block {detail.blockNumber.toLocaleString("en-US")}, {shortTime(detail.blockTime)}</dd></div>
        <div><dt>Feed</dt><dd>&ldquo;{detail.description}&rdquo; <ExplorerLink href={baseAddressUrl(detail.address)} /></dd></div>
        <div><dt>Created</dt><dd>{shortTime(detail.createdAt)} by <code title={detail.creator}>{shortAddress(detail.creator)}</code></dd></div>
      </dl>
    </section>
    <section aria-labelledby="constituents-title"><header className="grb-section-heading"><h2 id="constituents-title">Constituents</h2><span>{detail.constituents.length} stocks</span></header>
      <div className="grb-data-table-scroll"><table className="grb-table"><thead><tr><th>Stock</th><th>Weight at launch</th><th>Units per share</th><th>Feed price</th><th>Value per share</th><th>Feed updated</th></tr></thead><tbody>{detail.constituents.map(row => <tr key={row.feed}><th scope="row">{row.symbol ?? shortAddress(row.feed)}</th><td>{percentText(row.weightBps)}</td><td>{units(row.unitsWad)}</td><td>{usd8(row.answer, 4)}</td><td>{usd8(row.value, 4)}</td><td>{shortTime(row.updatedAt)}</td></tr>)}</tbody></table></div>
      <p className="grb-caption">NAV per share = the sum of units × feed price for each stock, rounded down per stock to 8 decimals, as the contract computes it.</p>
    </section>
    <OneClickBuy id="one-click" target={indexTarget(detail)} title="Buy this index" intro="Its stocks on Base mainnet in their weights now (each one’s value in the index), bought with USDC from your own wallet through the Aerodrome pools." />
  </>;
}

"use client";

import { useEffect, useMemo, useState } from "react";
import { formatUsdMicros } from "@/lib/nav-display";
import { shortTime } from "@/lib/product-market";
import { parseUsd } from "@/lib/stocks/wallet";
import { formatDifference } from "@/lib/stocks/pool-prices";
import { addressExplorerUrl } from "@/lib/stocks/mainnet";
import { AERO_SWAP_ROUTER, feePercentText } from "@/lib/oneclick/aero";
import { ONE_CLICK_DEADLINE_SECONDS, ONE_CLICK_DISABLED, basketLegs, capProblem, legFromJson, paidPerToken, type LegJson, type LegTarget, type QuotedLeg } from "@/lib/oneclick/route";
import { approvalMicros, centsProblem, feeRangePips, oneClickStep } from "@/lib/oneclick/panel";
import { baseRpc, quoteTotals, readBasketQuote, waitForBaseReceipt, type BasketQuote } from "@/lib/oneclick/quote";
import { BASE_CHAIN_ID, sendBasketOrder } from "@/lib/oneclick/send";
import { appendsOwnAttribution } from "@/lib/wallet/batch";
import { Icon } from "./Icons";
import { useClientConfig, currentBuilderSuffix, walletMayTransact } from "./ClientConfig";
import { RegionNotice, TransactGate, useRegionBlocked } from "./Eligibility";
import { useWalletAccount } from "./WalletAccount";
import { sendFromWalletOnBase } from "./WalletInvest";
import { walletCapabilities } from "./WalletBatch";

// One-click basket buy on Base mainnet (lib/oneclick/): the stocks of MAG7 or of an index, in their
// weights, bought with USDC from the visitor's own wallet through the pinned Aerodrome pools, the
// tokens going straight to that wallet. ENABLED by the owner's decision of 29 Nov 2026
// (ONE_CLICK_BUY_ENABLED is "true" in vite.config.ts), still untested with a real wallet and real USDC
// until the owner's own first small order. The Buy button exists in one state only (oneClickStep
// "review": not geoblocked, a wallet connected and attested, the amount within the caps, a live quote
// with no gate against it); every other state shows its reason instead. With the var at "false" (set
// it in vite.config.ts and redeploy) this panel is the live, read-only preview with no control that
// sends.

const SPENT_KEY = "grabit-one-click:";
const tokens = (amount: bigint) => { const whole = amount / 100_000_000n; return `${whole}.${(amount % 100_000_000n).toString().padStart(8, "0")}`; };
const percent = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

function spentToday(address: string): bigint {
  try { return BigInt(window.localStorage.getItem(`${SPENT_KEY}${address.toLowerCase()}:${new Date().toISOString().slice(0, 10)}`) ?? "0"); } catch { return 0n; }
}
function noteSpent(address: string, micros: bigint) {
  try { window.localStorage.setItem(`${SPENT_KEY}${address.toLowerCase()}:${new Date().toISOString().slice(0, 10)}`, (spentToday(address) + micros).toString()); } catch { /* The server counts it too. */ }
}

type Read = { state: "loading" } | { state: "live"; quote: BasketQuote; readAt: number } | { state: "unavailable"; reason: string };

/** The quote for `usd` dollars, read by the browser from Base a moment after the amount stops changing, and every 30 seconds. */
function useBasketQuote(target: LegTarget, totalMicros: bigint | null, slippageBps: number) {
  // Keyed by the target's content, so a target written inline does not read Base again on every render.
  const targetKey = JSON.stringify(target);
  const legs = useMemo(() => basketLegs(JSON.parse(targetKey) as LegTarget), [targetKey]);
  const key = "legs" in legs && totalMicros !== null && totalMicros > 0n ? `${legs.legs.map(leg => `${leg.symbol}:${leg.weightBps}`).join(",")}|${totalMicros}|${slippageBps}` : null;
  const [read, setRead] = useState<{ key: string; read: Read } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!key || !("legs" in legs) || totalMicros === null) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      readBasketQuote({ legs: legs.legs, totalMicros, slippageBps })
        .then(quote => { if (alive) setRead({ key, read: { state: "live", quote, readAt: Date.now() } }); })
        .catch(error => { if (alive) setRead({ key, read: { state: "unavailable", reason: error instanceof Error ? error.message : "Base could not be read." } }); });
    }, 400);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [key, legs, totalMicros, slippageBps, tick]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) setTick(value => value + 1); }, 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const current: Read = !key ? { state: "loading" } : read?.key === key ? read.read : { state: "loading" };
  return { problem: "problem" in legs ? legs.problem : null, read: current, retry: () => setTick(value => value + 1) };
}

export function OneClickBuy({ target, title, intro, id }: { target: LegTarget; title: string; intro: string; id?: string }) {
  const { oneClick } = useClientConfig();
  const blocked = useRegionBlocked();
  const { address, source, provider, busy, connect } = useWalletAccount();
  const connected = source === "wallet" && Boolean(address) && Boolean(provider);
  const [amount, setAmount] = useState("10");
  const totalMicros = parseUsd(amount);
  const { problem: legProblem, read, retry } = useBasketQuote(target, totalMicros, oneClick.maxSlippageBps);
  const cap = totalMicros === null ? "Enter an amount in dollars, such as 10." : capProblem(totalMicros, connected ? spentToday(address) : 0n, oneClick) ?? centsProblem(totalMicros);
  const quote = read.state === "live" ? read.quote : null;
  const totals = quote ? quoteTotals(quote) : null;
  const [sending, setSending] = useState<{ state: "working" | "done" | "failed"; message?: string; hashes?: string[]; prepared?: QuotedLeg[] } | null>(null);
  const titleId = `one-click-${target.kind}`;
  // What the panel offers now; only "review" has a control that sends (lib/oneclick/panel.ts).
  const step = oneClickStep({ enabled: oneClick.enabled, blocked, connected, amountProblem: cap, read: read.state, blockers: quote?.blockers ?? [] });

  async function buy() {
    if (step !== "review" || !provider || !totalMicros) return;
    setSending({ state: "working", message: "Checking the order on the server…" });
    try {
      const response = await fetch("/api/one-click/quote", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target, usd: Number(totalMicros) / 1e6, address, attested: true, intent: "sign" }) });
      const body = await response.json() as { error?: string; quote?: { legs: LegJson[] }; deadline?: string; calls?: { to: string; data: string }[] };
      if (!response.ok || !body.quote || !body.deadline || !body.calls) throw new Error(body.error ?? "The order could not be prepared.");
      const legs: QuotedLeg[] = body.quote.legs.map(legFromJson);
      // The server has counted this order against the wallet's day, whether or not the wallet confirms it.
      noteSpent(address, totalMicros);
      const capabilities = await walletCapabilities(provider, address, BASE_CHAIN_ID);
      setSending({ state: "working", prepared: legs, message: `Confirm in your wallet: an approval of exactly ${formatUsdMicros(approvalMicros(legs), 2)} USDC to the Aerodrome swap router, then ${legs.length} ${legs.length === 1 ? "swap" : "swaps"}.` });
      const sent = await sendBasketOrder({
        enabled: oneClick.enabled, mayTransact: walletMayTransact, provider, from: address, totalMicros, legs, deadline: BigInt(body.deadline), serverCalls: body.calls, capabilities,
        dataSuffix: currentBuilderSuffix(), sdkAttribution: appendsOwnAttribution(provider), rpc: (method, params) => baseRpc(method, params),
        sendOne: call => sendFromWalletOnBase(provider, address, call), waitReceipt: hash => waitForBaseReceipt(hash),
      });
      setSending({ state: "done", hashes: sent.transactionHashes });
    } catch (error) {
      setSending({ state: "failed", message: error instanceof Error ? error.message : "The order did not go through." });
    }
  }

  const chip = read.state === "live" ? (quote!.blockers.length ? "is-waiting" : "is-matched") : read.state === "unavailable" ? "is-unavailable" : "is-loading";
  const chipText = read.state === "live" ? `Live · Base block ${quote!.blockNumber.toLocaleString("en-US")}` : read.state === "unavailable" ? "Unavailable" : "Reading Base…";

  // Off, the panel is a read-only preview: one line that opens, so the page is not led by a control that cannot send.
  const heading = <header className="grb-section-heading"><div><h2 id={titleId}>{title}</h2><p>{intro}</p></div><span className={`grb-check-chip ${chip}`} aria-live="polite">{read.state === "live" && !quote!.blockers.length ? <Icon name="check" size={15} /> : <i aria-hidden="true" />}{chipText}</span></header>;
  const body = <>
    {oneClick.enabled && <div className="grb-data-notice grb-one-click-live" role="note"><Icon name="info" /><span><b>Real USDC on Base mainnet, at most ${oneClick.maxOrderUsd} an order.</b> Unlike the rest of this page, which uses demo funds on Base Sepolia, this buys real Coinbase tokenized stocks with real USDC from your own wallet, up to ${oneClick.dailyUsd} a day per wallet. A purchase cannot be undone here, so start small.</span></div>}
    {!oneClick.enabled && <div className="grb-data-notice grb-one-click-off" role="status"><Icon name="info" /><span><b>{ONE_CLICK_DISABLED}.</b> This is a real-money path on Base mainnet, so sending stays off until Basegate turns it on. The quote below is live and read-only; nothing in this panel can send a transaction.</span></div>}
    {legProblem ? <p className="grb-pool-summary">Unavailable: {legProblem}</p> : <>
      <div className="grb-lending-amount grb-one-click-amount">
        <label htmlFor={`${titleId}-amount`}>Amount in USDC</label>
        <div className="grb-lending-amount-box"><input id={`${titleId}-amount`} inputMode="decimal" autoComplete="off" value={amount} placeholder="10" onChange={event => setAmount(event.target.value)} aria-invalid={Boolean(cap)} aria-describedby={`${titleId}-help`} /><span className="grb-token-chip">USDC</span></div>
        <p id={`${titleId}-help`} className={cap ? "is-problem" : undefined}>{cap ?? <>Up to <b>${oneClick.maxOrderUsd}</b> an order and <b>${oneClick.dailyUsd}</b> a day per wallet. Each stock is protected by a {percent(oneClick.maxSlippageBps)} slippage limit and a 10-minute deadline.</>}</p>
      </div>
      {read.state === "unavailable" && <p className="grb-pool-summary">Unavailable: {read.reason} <button type="button" className="grb-text-button" onClick={retry}>Try again</button></p>}
      {quote && quote.blockers.length > 0 && <div className="grb-inline-error" role="status"><b>Buying would be refused now:</b><ul>{quote.blockers.map(blocker => <li key={blocker}>{blocker}</li>)}</ul></div>}
      {quote && <details className="bg-fold bg-fold-inline"><summary>Per stock</summary><div className="grb-data-table-scroll"><table className="grb-table"><thead><tr><th>Stock</th><th>Weight</th><th>USDC in</th><th>You would receive</th><th>Minimum accepted</th><th>Price paid</th><th>Pool fee</th><th>Price impact</th><th>Pool vs NAV</th></tr></thead>
        <tbody>{quote.legs.map(leg => <tr key={leg.symbol}><th scope="row">{leg.symbol}</th><td>{percent(leg.weightBps)}</td><td>{formatUsdMicros(leg.amountIn, 2)}</td><td>{tokens(leg.amountOut)}</td><td>{tokens(leg.minOut)}</td><td>{formatUsdMicros(paidPerToken(leg.amountIn, leg.amountOut), 2)}</td><td><a className="grb-inline-tx" href={addressExplorerUrl(leg.pool)} target="_blank" rel="noreferrer">{feePercentText(leg.feePips)}<Icon name="external" size={12} /><span className="grb-sr-only"> {leg.symbol} pool on Basescan (opens in a new tab)</span></a></td><td>{percent(leg.impactBps)}</td><td>{formatDifference(leg.gapBps)}</td></tr>)}</tbody></table></div></details>}
      {quote && totals && <details className="bg-fold bg-fold-inline bg-terms"><summary>Quote · {formatUsdMicros(totals.paidMicros, 2)} USDC</summary><dl className="grb-facts">
        <div><dt>You pay</dt><dd>{formatUsdMicros(totals.paidMicros, 2)} USDC</dd></div>
        <div><dt>Worth at the NAV feeds</dt><dd>{formatUsdMicros(totals.navValueMicros, 2)}</dd></div>
        <div><dt>Largest price impact</dt><dd>{percent(totals.worstImpactBps)} (fee included)</dd></div>
        <div><dt>Where the tokens go</dt><dd>Straight to your own wallet; Basegate never holds them</dd></div>
        <div><dt>Network</dt><dd>Base, gas paid by your wallet in ETH</dd></div>
        <div><dt>Wallet confirmations</dt><dd>1 with a wallet that batches; otherwise {quote.legs.length + 1}: approve USDC, then each stock</dd></div>
        <div><dt>Quoted</dt><dd>Base block {quote.blockNumber.toLocaleString("en-US")}, {shortTime(quote.blockTime)}</dd></div>
      </dl></details>}
      {step === "region" && <RegionNotice />}
      {step === "gated" && <p className="grb-caption" role="status">Nothing can be sent while {quote!.blockers.length === 1 ? "that reason holds" : "those reasons hold"}. The quote is read again every 30 seconds.</p>}
      {step === "connect" && <div className="grb-one-click-connect"><p>Connect a wallet that holds USDC on Base to buy.</p><button type="button" className="grb-button" disabled={busy} onClick={() => void connect()}><Icon name="wallet" size={17} />{busy ? "Connecting…" : "Connect wallet"}</button></div>}
      {(step === "amount" || step === "unavailable" || step === "reading" || step === "review") && <TransactGate address={address}>
        {step === "amount" && <p className="grb-caption" role="status">Nothing to send yet: {cap}</p>}
        {step === "unavailable" && <p className="grb-caption" role="status">Nothing can be sent until Base can be read.</p>}
        {step === "reading" && <p className="grb-caption" role="status">Reading the quote from Base…</p>}
        {step === "review" && quote && <div className="grb-one-click-review" role="group" aria-labelledby={`${titleId}-review`}>
          <h3 id={`${titleId}-review`}>Review before you buy</h3>
          <dl className="grb-facts">
            <div><dt>You pay</dt><dd>{formatUsdMicros(approvalMicros(quote.legs), 2)} USDC, real funds on Base mainnet</dd></div>
            <div><dt>USDC approval</dt><dd>Exactly {formatUsdMicros(approvalMicros(quote.legs), 2)} USDC to the Aerodrome swap router <a className="grb-inline-tx" href={addressExplorerUrl(AERO_SWAP_ROUTER)} target="_blank" rel="noreferrer">{shortAddress(AERO_SWAP_ROUTER)}<Icon name="external" size={12} /><span className="grb-sr-only"> on Basescan (opens in a new tab)</span></a>, never an unlimited allowance</dd></div>
            <div><dt>Minimum received</dt><dd><ul className="grb-one-click-minimums">{quote.legs.map(leg => <li key={leg.symbol}>{leg.symbol} at least {tokens(leg.minOut)}</li>)}</ul></dd></div>
            <div><dt>Slippage limit</dt><dd>{percent(quote.slippageBps)} a stock; a swap that would give less than its minimum fails instead</dd></div>
            <div><dt>Fees</dt><dd>Pool fee {(({ low, high }) => low === high ? feePercentText(low) : `${feePercentText(low)} to ${feePercentText(high)}`)(feeRangePips(quote.legs))} a stock, already in these amounts; nothing to Basegate; gas in ETH from your wallet</dd></div>
            <div><dt>Deadline</dt><dd>{ONE_CLICK_DEADLINE_SECONDS / 60} minutes from the quote’s block</dd></div>
          </dl>
          <p className="grb-caption">When you press Buy, the server quotes once more and sets each minimum from that fresh quote less {percent(quote.slippageBps)}; they are shown here before your wallet opens. The order then counts toward this wallet’s ${oneClick.dailyUsd} a day, whether or not you confirm it in the wallet. With a wallet that sends the swaps one by one, a swap can fail after others went through: the stocks already bought stay in your wallet.</p>
          <button type="button" className="grb-button" disabled={sending?.state === "working"} onClick={() => void buy()}>{sending?.state === "working" ? "Buying…" : <>Buy for {formatUsdMicros(approvalMicros(quote.legs), 2)} USDC <Icon name="arrow" size={17} /></>}</button>
        </div>}
      </TransactGate>}
      {sending?.message && <p className={sending.state === "failed" ? "grb-inline-error" : "grb-caption"} role="status">{sending.message}</p>}
      {sending?.state === "working" && sending.prepared && <p className="grb-caption" role="status">Minimums from the server’s quote: {sending.prepared.map(leg => `${leg.symbol} ${tokens(leg.minOut)}`).join(" · ")}.</p>}
      {sending?.state === "done" && <p className="grb-caption" role="status">Bought. {sending.hashes?.map(hash => <a key={hash} className="grb-inline-tx" href={`https://basescan.org/tx/${hash}`} target="_blank" rel="noreferrer">View on Basescan<Icon name="external" size={12} /></a>)}</p>}
      <p className="grb-caption">Quoted by your browser from the Aerodrome Slipstream quoter and the pinned pools, priced against the Coinbase NAV feeds. Price paid is USDC per whole token after the pool fee; price impact is that price against the pool’s mid price. The order would be refused while the US session is closed, a feed is over 24 hours old or a token is paused, or any pool is more than 1% from its NAV feed. Coinbase tokenized stocks are not available to U.S. persons.</p>
      {oneClick.enabled && <p className="grb-caption grb-one-click-terms" role="note"><b>Not an offer and not advice.</b> Basegate never holds your funds and issues nothing: you buy Coinbase tokenized stocks on Aerodrome’s pools from your own wallet, and the tokens go straight to it. Basegate takes no fee, gives no investment advice and promises no return. What the tokens are, and any rights they carry, are set by their issuer’s terms, not by Basegate. Basegate is independent: it is not affiliated with, endorsed by or sponsored by Coinbase, Aerodrome, Base or any company named here. Not available to U.S. persons or in the United States and its territories.</p>}
    </>}
  </>;
  return <section className={`grb-proof-history grb-pool-check grb-one-click${oneClick.enabled ? "" : " is-off"}`} id={id} aria-labelledby={titleId}>
    {oneClick.enabled ? <>{heading}{body}</> : <details className="bg-fold"><summary><h2 id={titleId}>{title}</h2><span className="bg-fold-tag">Read-only preview</span></summary>{body}</details>}
  </section>;
}

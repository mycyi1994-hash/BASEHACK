"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatUsdMicros } from "@/lib/nav-display";
import { DEMO_ORDER_EVENT, formatShares, parseShares, formatSharesShort } from "@/lib/demo/format";
import { FUND_WALLET_CHAIN, fundExplorer, fundRpc, simulateFundCall, type TransactionCall } from "@/lib/stocks/fund";
import { checkSettlement, firstRecordAtOrAfter, withPremiumSlippage, type SettlementCheck } from "@/lib/calls/desk";
import {
  PUT_DESK_RULES, PUT_DESK_TERMS, capacityFor, checkPutPremium, putDeskCalls, putDeskErrorMessage, putDeskFilled, putPayoffCurve, putPayoutFor,
  putPremiumCost, putPremiumPerShareMicros, putPremiumYield, putStrikeFor, readPutDesk,
  type PutDeskAccount, type PutDeskAction, type PutDeskState, type PutDeskTerms, type PutEpoch,
} from "@/lib/puts/desk";
import { deployedAddress } from "@/lib/deployment";
import { Icon, Skeleton } from "./Icons";
import GasNotice from "./GasNotice";
import { useWalletAccount } from "./WalletAccount";
import { NotDeployedNotice } from "./NotDeployed";
import { TxLink, sendFromWallet, switchToTestnet, useWalletChain, useWalletProvider } from "./WalletInvest";
import { approveThenAct, batchedLabel, usesSendCalls } from "./WalletBatch";
import { RegionNotice, TransactGate } from "./Eligibility";
import { useTransactState } from "./ClientConfig";
import { ChartHead, useWidth } from "./ChartParts";
import { newYork, parseUsdInput, plain, useNavPreview } from "./CoveredCalls";

// Cash-secured puts on MAG7 (contracts/GrabitPutDesk.sol): writers deposit demo dollars as collateral
// for a weekly epoch and receive the premiums of the puts the desk sells against it; anyone buys those
// puts with demo dollars at the Black–Scholes price the contract computes, which the page recomputes.
// Demo dollars and MAG7 have no value.

const usd = (micros: bigint) => formatUsdMicros(micros < 0n ? -micros : micros, 2);
// A strike is fixed to the micro on chain: four decimals, so $102.6072 is not shown as $102.60.
const strikeUsd = (micros: bigint) => formatUsdMicros(micros, 4);
const signedUsd = (micros: bigint) => `${micros < 0n ? "−" : "+"}${usd(micros)}`;
const premiumUsd = (micros: bigint) => formatUsdMicros(micros, 4);
const percent = (fraction: number, digits = 2) => `${(fraction * 100).toFixed(digits)}%`;

// ---- The payoff chart ----

/** Profit or loss per share at expiry, against the settlement NAV: holding MAG7, writing one put, and buying one put. */
export function PutPayoffChart({ startNavMicros, strikeMicros, premiumMicros }: { startNavMicros: bigint; strikeMicros: bigint; premiumMicros: bigint }) {
  const [plotRef, width] = useWidth(640);
  const W = width;
  const H = 260;
  const top = 18;
  const bottom = 30;
  const left = 56;
  const points = useMemo(() => putPayoffCurve(startNavMicros, strikeMicros, premiumMicros), [startNavMicros, strikeMicros, premiumMicros]);
  const values = points.flatMap(point => [point.holdMicros, point.writeMicros, point.putMicros]).map(Number);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low || 1;
  const first = Number(points[0].navMicros);
  const last = Number(points[points.length - 1].navMicros);
  const x = (nav: bigint | number) => left + (Number(nav) - first) / (last - first) * (W - left - 8);
  const y = (value: bigint | number) => top + (high - Number(value)) / span * (H - top - bottom);
  const path = (key: "holdMicros" | "writeMicros" | "putMicros") => points.map((point, index) => `${index ? "L" : "M"}${x(point.navMicros).toFixed(1)},${y(point[key]).toFixed(1)}`).join(" ");
  const ticks = [0.8, 0.9, 1, 1.1, 1.2].map(move => Number(startNavMicros) * move);
  const levels = [low, 0, high].filter((value, index, all) => all.indexOf(value) === index);
  return <figure className="grb-calls-chart" aria-labelledby="puts-payoff-title">
    <ChartHead id="puts-payoff-title" title="What a put is worth at expiry" question="Explain the cash-secured put payoff chart: holding MAG7, writing one put against demo-dollar collateral, and buying one put, at the strike and premium shown." />
    <ul className="grb-lq-legend">
      <li><i className="is-line-held" aria-hidden="true" />Hold MAG7</li>
      <li><i className="is-line-pool" aria-hidden="true" />Write a put (collateral deposited)</li>
      <li><i className="grb-calls-legend-call" aria-hidden="true" />Buy one put</li>
    </ul>
    <div className="grb-lq-plot" ref={plotRef}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Profit or loss per share at expiry, by the settlement NAV from ${usd(points[0].navMicros)} to ${usd(points[points.length - 1].navMicros)}. A writer keeps the premium of ${premiumUsd(premiumMicros)} while the NAV ends at or above the strike of ${strikeUsd(strikeMicros)}, and pays what it ends below it; one put pays what the NAV ends below the strike, less its premium.`}>
        {levels.map(level => <g key={level}><line className={level === 0 ? "grb-calls-zero" : "grb-lq-base"} x1={left} x2={W - 8} y1={y(level)} y2={y(level)} /><text className="grb-lq-tick" x={left - 6} y={y(level) + 4} textAnchor="end">{level === 0 ? "$0" : signedUsd(BigInt(Math.round(level)))}</text></g>)}
        <line className="grb-income-strike" x1={x(strikeMicros)} x2={x(strikeMicros)} y1={top} y2={H - bottom} />
        <text className="grb-lq-tick" x={x(strikeMicros) + 4} y={top + 10}>Strike {strikeUsd(strikeMicros)}</text>
        <path className="grb-calls-hold" d={path("holdMicros")} />
        <path className="grb-calls-deposit" d={path("writeMicros")} />
        <path className="grb-calls-call" d={path("putMicros")} />
        {ticks.map(tick => <text key={tick} className="grb-lq-tick" x={x(tick)} y={H - 9} textAnchor="middle">{usd(BigInt(Math.round(tick)))}</text>)}
      </svg>
    </div>
    <p className="grb-caption grb-lq-note">At the settlement NAV on the axis, per MAG7 share, against the NAV the epoch started at. Below the strike the writer pays the buyer the difference in demo dollars, from the collateral; above it the writer keeps the premium and the collateral.</p>
  </figure>;
}

// ---- The pricing explainer ----

/** How a week's put is priced and what it pays, from the latest NAV (or one the reader types), recomputed in the browser. */
function PutPricingExplainer({ terms, live }: { terms: PutDeskTerms; live: { startNavMicros: bigint; strikeMicros: bigint } | null }) {
  const preview = useNavPreview();
  const [typed, setTyped] = useState("");
  const typedNav = typed ? parseUsdInput(typed) : null;
  const previewNav = preview && preview.state !== "unavailable" ? preview.navMicros : null;
  const nav = typed ? typedNav : live?.startNavMicros ?? previewNav;
  const strike = nav && nav > 0n ? (live && !typed ? live.strikeMicros : putStrikeFor(nav, terms.strikeBps)) : null;
  const premium = nav && strike ? putPremiumPerShareMicros(nav, strike, PUT_DESK_RULES.epochSeconds, terms) : null;
  const yieldNow = strike && premium !== null ? putPremiumYield(premium, strike) : null;
  const status = typed ? null
    : live ? <span className="grb-badge">Live epoch</span>
    : !preview ? <span className="grb-badge">Loading…</span>
    : preview.state === "unavailable" ? <span className="grb-badge is-muted">UNAVAILABLE</span>
    : <span className="grb-badge">{preview.state === "live" ? "LIVE" : "STALE"}</span>;
  const wait = <Skeleton width={72} />;
  const figure = (value: ReactNode) => (nav === null ? (preview === null && !typed ? wait : "—") : value);

  return <section className="grb-income-section grb-calls-explainer" aria-labelledby="puts-pricing-title">
    <header className="grb-section-heading"><div><h2 id="puts-pricing-title">How a week’s put is priced</h2><p>Black–Scholes at {percent(terms.volatility, 0)} volatility and a {percent(terms.rate, 0)} rate a year, the way the desk computes it on chain, recomputed here in your browser.</p></div>{status}</header>
    <div className="grb-calls-nav">
      <div>
        <span>{typed ? "NAV you entered" : live ? "This epoch started at" : "MAG7 NAV"}</span>
        <strong>{nav !== null ? usd(nav) : figure(null)}</strong>
        <small>{typed ? "Your own figure, to see the arithmetic" : live ? "The NAV record the strike was set from"
          : !preview ? "Reading the MAG7 NAV…" : preview.state === "unavailable" ? preview.reason : `${preview.source}, as of ${newYork(Math.floor(Date.parse(preview.asOf) / 1000))}${preview.state === "stale" ? ". The feeds hold their last answer outside the US session." : ""}`}</small>
      </div>
      <label className="grb-calls-try"><span>Try another NAV</span><input inputMode="decimal" autoComplete="off" placeholder={nav !== null ? plain(nav) : "100.00"} value={typed} onChange={event => setTyped(event.target.value)} aria-invalid={Boolean(typed) && typedNav === null} />{typed && <button type="button" className="grb-text-button" onClick={() => setTyped("")}>Reset</button>}</label>
    </div>
    <div className="grb-fund-grid grb-income-tiles">
      <article><span>Strike</span><strong>{figure(strike !== null ? usd(strike) : "—")}</strong><small>{terms.strikeBps / 100}% below the starting NAV</small></article>
      <article><span>Premium per share</span><strong>{figure(premium !== null ? usd(premium) : "—")}</strong><small>For a put that expires in 7 days</small></article>
      <article><span>Collateral per put</span><strong>{figure(strike !== null ? usd(strike) : "—")}</strong><small>Demo dollars equal to the strike secure one put</small></article>
      <article><span>Premium for a week</span><strong>{figure(yieldNow ? percent(yieldNow.week) : "—")}</strong><small>Of the collateral, for this week only, in demo dollars</small></article>
    </div>
    {nav !== null && strike !== null && premium !== null ? <PutPayoffChart startNavMicros={nav} strikeMicros={strike} premiumMicros={premium} /> : null}
    <p className="grb-caption">The premium is what one put on one MAG7 share costs when the epoch starts; a put bought later is priced again at the NAV and the time left then. It is a model price at a volatility fixed when the desk was deployed, not a market quote. A writer can lose up to the strike less the premium on each put if MAG7 falls to nothing. Demo dollars and MAG7 have no value.</p>
  </section>;
}

// ---- How it works ----

function PutDeskTerms({ terms }: { terms: PutDeskTerms }) {
  return <details className="grb-lending-market bg-fold">
    <summary className="grb-section-heading"><div><h2 id="puts-terms-title">How the put desk works</h2><p>Every rule is in the contract, and nobody can change it after deployment.</p></div></summary>
    <ol className="grb-calls-steps">
      <li><b>Deposit demo dollars</b><span>Deposits are collateral for the next epoch and can be taken back until it starts.</span></li>
      <li><b>The epoch starts</b><span>Anyone can start it once the last one has settled. The strike is set {terms.strikeBps / 100}% below the latest NAV record, which must be under an hour old; the puts expire 7 days later. The desk sells puts on as many MAG7 shares as the collateral pays for at the strike, never more.</span></li>
      <li><b>Puts are sold</b><span>Anyone buys puts with demo dollars, up to that capacity, until a day before expiry, at the Black–Scholes price of that moment. The premiums go to the writers.</span></li>
      <li><b>Settlement</b><span>The puts settle against the first MAG7 NAV record at or after expiry. Records are taken only during the US session, so an expiry on a weekend, a holiday or overnight settles on the next session’s first record.</span></li>
      <li><b>Claim</b><span>Each put pays demo dollars worth what the NAV ends below the strike. Writers get the rest of their collateral back with their share of every premium, or deposit it again for the next epoch.</span></li>
    </ol>
    <dl className="grb-fund-facts">
      <div><dt>Epoch</dt><dd>7 days from its start</dd></div>
      <div><dt>Strike</dt><dd>{terms.strikeBps / 100}% below the starting NAV</dd></div>
      <div><dt>Collateral</dt><dd>Demo dollars; puts on at most collateral ÷ strike shares</dd></div>
      <div><dt>Volatility and rate</dt><dd>{percent(terms.volatility, 0)} and {percent(terms.rate, 0)} a year, fixed</dd></div>
      <div><dt>Sales close</dt><dd>A day before expiry</dd></div>
      <div><dt>Settlement record</dt><dd>The first at or after expiry, proved by the NAV registry; the epoch settles 2 hours after a valid first record is submitted</dd></div>
      <div><dt>If no record comes</dt><dd>After 14 days anyone can void the epoch: premiums go back to buyers, collateral to writers</dd></div>
      <div><dt>Administrator</dt><dd>None. No owner, no pause, no setter</dd></div>
    </dl>
  </details>;
}

// ---- The live desk ----

type Step = { key: "approve" | "action"; label: string; state: "idle" | "wallet" | "chain" | "done"; hash?: string };
type Panel = "deposit" | "withdrawDeposit" | "buyPuts";
const PANELS: Array<{ key: Panel; label: string }> = [{ key: "deposit", label: "Deposit dUSD" }, { key: "withdrawDeposit", label: "Withdraw deposit" }, { key: "buyPuts", label: "Buy puts" }];

function PutEpochCard({ desk }: { desk: PutDeskState }) {
  const epoch = desk.current;
  if (!epoch) return <article className="grb-calls-epoch"><h3>No put epoch has started yet</h3><p className="grb-caption">The first starts once demo dollars are deposited and someone starts it while the NAV record is under an hour old.</p></article>;
  const quote = desk.quote;
  const left = epoch.expiry - desk.time;
  const check = quote && quote.perShareMicros !== null ? checkPutPremium(quote.perShareMicros, quote.navMicros, epoch.strikeMicros, left, desk.terms) : null;
  const status = epoch.status === "live" ? (left > 0 ? "Live" : epoch.settlementSubmittedAt ? "Settling" : "Expired, waiting for a record") : epoch.status === "settled" ? "Settled" : "Voided";
  return <article className="grb-calls-epoch">
    <header><h3>Put epoch {epoch.id}</h3><span className="grb-badge">{status}</span></header>
    <div className="bg-epoch">
      <div className="bg-epoch-strike"><strong title={strikeUsd(epoch.strikeMicros)}>{usd(epoch.strikeMicros)}</strong><span>strike</span></div>
      <div className="bg-epoch-bar" role="img" aria-label={`Puts sold: ${formatShares(epoch.soldShares)} of ${formatShares(epoch.capacityShares)} MAG7`}><i style={{ width: `${epoch.capacityShares > 0n ? Number(epoch.soldShares * 1000n / epoch.capacityShares) / 10 : 0}%` }} /></div>
      <div className="bg-epoch-sold"><span>{formatSharesShort(epoch.soldShares, 2)} / {formatSharesShort(epoch.capacityShares, 2)} MAG7 sold</span><b>{usd(epoch.premiumsMicros)} premiums</b></div>
      <p className="bg-epoch-meta">{newYork(epoch.expiry)} · {usd(epoch.collateralMicros)} collateral</p>
    </div>
    <details className="bg-fold bg-fold-inline bg-terms"><summary>Epoch terms</summary><dl className="grb-fund-facts">
      <div><dt>Strike</dt><dd>{strikeUsd(epoch.strikeMicros)}<small> from a NAV of {usd(epoch.startNavMicros)}</small></dd></div>
      <div><dt>Expiry</dt><dd>{newYork(epoch.expiry)}</dd></div>
      <div><dt>Collateral</dt><dd>{usd(epoch.collateralMicros)}<small> secures puts on {formatShares(epoch.capacityShares)} MAG7</small></dd></div>
      <div><dt>Puts sold</dt><dd>{formatShares(epoch.soldShares)} MAG7 · {formatShares(epoch.capacityShares - epoch.soldShares)} left</dd></div>
      <div><dt>Premiums</dt><dd>{usd(epoch.premiumsMicros)}</dd></div>
      <div><dt>Premium at the start</dt><dd>{premiumUsd(epoch.startPremiumMicros)} a share</dd></div>
    </dl></details>
    {epoch.status === "live" && left > 0 && <div className="grb-calls-quote" role="status">
      {quote && quote.perShareMicros !== null && check ? <>
        <p><b>One put now: {premiumUsd(quote.perShareMicros)}</b> at a NAV of {usd(quote.navMicros)} ({newYork(quote.navEffectiveAt)}), {Math.floor(left / 3600)} hours to expiry, as the contract computes it.</p>
        <p className={check.matches ? "grb-calls-match" : "grb-inline-error"}><Icon name={check.matches ? "check" : "info"} size={15} />Recomputed in your browser: {premiumUsd(check.recomputedMicros)}. {check.matches ? "It matches." : "It does not match. Do not buy until this is explained."}</p>
      </> : <p>{quote?.perShareMicros === null ? quote.reason : "Reading the price…"}</p>}
    </div>}
    {epoch.settlementSubmittedAt > 0 && <p className="grb-caption">Settlement record: NAV {usd(epoch.settlementNavMicros)} at {newYork(epoch.settlementEffectiveAt)}{epoch.status === "live" ? `, the first at or after expiry by the NAV registry; the epoch can settle from ${newYork(epoch.settlementSubmittedAt + PUT_DESK_RULES.challengeSeconds)}.` : `; the puts paid ${usd(epoch.payoutMicros)}.`}</p>}
  </article>;
}

function PutHistory({ history }: { history: PutEpoch[] }) {
  const [checks, setChecks] = useState<Record<number, SettlementCheck | "checking">>({});
  if (!history.length) return <p className="grb-lending-empty">No put epoch has settled yet.</p>;
  const verify = (epoch: PutEpoch) => {
    setChecks(current => ({ ...current, [epoch.id]: "checking" }));
    void checkSettlement(epoch).then(result => setChecks(current => ({ ...current, [epoch.id]: result })));
  };
  return <div className="grb-data-table-scroll"><table className="grb-table">
    <thead><tr><th scope="col">Epoch</th><th scope="col">Strike</th><th scope="col">Expiry</th><th scope="col">Settled at</th><th scope="col">Puts paid</th><th scope="col">Premiums</th><th scope="col">First record after expiry</th></tr></thead>
    <tbody>{history.map(epoch => {
      const check = checks[epoch.id];
      return <tr key={epoch.id}>
        <th scope="row">{epoch.id}</th>
        <td>{strikeUsd(epoch.strikeMicros)}</td>
        <td>{newYork(epoch.expiry)}</td>
        <td>{epoch.status === "voided" ? "Voided: no record came" : <>{usd(epoch.settlementNavMicros)}<small> {newYork(epoch.settlementEffectiveAt)}</small></>}</td>
        <td>{epoch.status === "voided" ? "—" : usd(epoch.payoutMicros)}</td>
        <td>{usd(epoch.premiumsMicros)}</td>
        <td>{epoch.status === "voided" ? "—" : !check ? <button type="button" className="grb-small-button" onClick={() => verify(epoch)}>Check</button>
          : check === "checking" ? "Reading the registry…" : check.state === "match" ? <span className="grb-calls-match"><Icon name="check" size={14} />Matches the registry</span>
          : check.state === "mismatch" ? <span className="grb-inline-error">Does not match</span> : check.reason}</td>
      </tr>;
    })}</tbody>
  </table></div>;
}

function PutDeskSection() {
  const provider = useWalletProvider();
  const { address, source, busy: connecting, message, connect } = useWalletAccount();
  const connected = source === "wallet" && Boolean(address);
  const transact = useTransactState(address);
  const chain = useWalletChain(provider, connected ? address : "");
  const onTestnet = chain === FUND_WALLET_CHAIN.chainId;
  const ready = Boolean(provider) && connected && onTestnet && transact === "ready";
  const owner = ready ? address : null;

  const [snapshot, setSnapshot] = useState<{ owner: string | null; desk: PutDeskState; account: PutDeskAccount | null } | null>(null);
  const [readFailure, setReadFailure] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [watermark, setWatermark] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [panel, setPanel] = useState<Panel>("deposit");
  const [amount, setAmount] = useState("");
  const [working, setWorking] = useState(false);
  const [steps, setSteps] = useState<Step[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; hash: string } | null>(null);
  const failureRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (failure) failureRef.current?.focus(); }, [failure]);

  useEffect(() => {
    let cancelled = false;
    readPutDesk(owner, { minBlock: watermark })
      .then(result => { if (!cancelled) { setSnapshot({ owner, ...result }); setReadFailure(null); } })
      .catch(error => { if (!cancelled) setReadFailure(putDeskErrorMessage(error)); });
    return () => { cancelled = true; };
  }, [owner, watermark, reload]);
  useEffect(() => {
    if (working) return;
    const timer = window.setInterval(() => { if (!document.hidden) setReload(value => value + 1); }, 60_000);
    return () => window.clearInterval(timer);
  }, [working]);

  const desk = snapshot?.desk ?? null;
  const account = snapshot && snapshot.owner === owner ? snapshot.account : null;
  const epoch = desk?.current ?? null;
  const live = epoch?.status === "live" ? epoch : null;
  const quote = desk?.quote && desk.quote.perShareMicros !== null ? desk.quote : null;
  // Deposits and withdrawals are in demo dollars; puts are counted in MAG7 shares.
  const size = panel === "buyPuts" ? parseShares(amount) : amount ? parseUsdInput(amount) : null;
  const available = live ? live.capacityShares - live.soldShares : 0n;
  const cost = panel === "buyPuts" && quote && size ? putPremiumCost(size, quote.perShareMicros) : null;
  const maxCost = cost !== null ? withPremiumSlippage(cost) : null;
  const max = !account ? null : panel === "deposit" ? account.dollarsMicros : panel === "withdrawDeposit" ? account.pendingDeposit : available;
  const problem = !account || !desk ? null
    : size === null || size === 0n ? (panel === "buyPuts" ? "Enter an amount of MAG7." : "Enter an amount of demo dollars.")
    : panel === "deposit" && size > account.dollarsMicros ? (account.dollarsMicros === 0n ? "This wallet holds no demo dollars yet. Claim them on the MAG7 page first." : "That is more demo dollars than this wallet holds.")
    : panel === "withdrawDeposit" && size > account.pendingDeposit ? `You have ${usd(account.pendingDeposit)} deposited for the next epoch.`
    : panel === "buyPuts" && !live ? "No put epoch is live right now."
    : panel === "buyPuts" && !quote ? (desk.quote?.perShareMicros === null ? desk.quote.reason : "Reading the price…")
    : panel === "buyPuts" && size > available ? `The collateral secures puts on ${formatShares(available)} more MAG7 this epoch.`
    : panel === "buyPuts" && maxCost !== null && maxCost > account.dollarsMicros ? "That costs more demo dollars than this wallet holds."
    : panel === "buyPuts" && cost === 0n ? "That buys too few puts to cost anything. Enter a larger amount."
    : null;
  const approveFor = panel === "deposit" ? size : panel === "buyPuts" ? maxCost : null;
  const needsApproval = account !== null && approveFor !== null && account.dollarAllowanceMicros < approveFor;

  async function send(action: PutDeskAction, request: TransactionCall, label: string, approval: { call: TransactionCall; label: string } | null, text: string) {
    if (!provider || !address) return;
    const from = address;
    const mark = (key: Step["key"], state: Step["state"], hash?: string) => setSteps(current => current.map(step => step.key === key ? { ...step, state, hash: hash ?? step.hash } : step));
    setWorking(true); setFailure(null); setDone(null);
    let block = Math.max(watermark, desk?.block ?? 0);
    try {
      // One confirmation for the approval and the deposit or purchase where the wallet batches (EIP-5792).
      const batched = await usesSendCalls(provider, from, Boolean(approval)).catch(() => false);
      setSteps(batched && approval ? [{ key: "action", label: batchedLabel(approval.label, label), state: "idle" }]
        : [...(approval ? [{ key: "approve", label: approval.label, state: "idle" } as Step] : []), { key: "action", label, state: "idle" }]);
      const { receipt, hash } = await approveThenAct({
        provider, from, approval: approval?.call ?? null, action: request, batched, minBlock: block,
        markApproval: (state, txHash) => mark("approve", state, txHash), markAction: (state, txHash) => mark("action", state, txHash),
        sendOne: sendFromWallet, simulateAction: simulateFundCall, approvalFailed: "The approval failed on Base Sepolia.",
      });
      block = Math.max(block, receipt.block);
      if (receipt.status !== "success" || !putDeskFilled(receipt, action)) throw new Error("The transaction did not go through on Base Sepolia. See it on Basescan.");
      mark("action", "done");
      setDone({ text, hash });
      setAmount("");
      setWatermark(current => Math.max(current, receipt.block));
      window.dispatchEvent(new CustomEvent(DEMO_ORDER_EVENT, { detail: { block: receipt.block } }));
    } catch (error) {
      setFailure(putDeskErrorMessage(error));
      setWatermark(current => Math.max(current, block));
      setReload(value => value + 1);
    } finally {
      setWorking(false);
    }
  }

  function runPanel() {
    if (!account || size === null || problem) return;
    if (panel === "deposit") void send("deposit", putDeskCalls.deposit(size), "Deposit collateral for the next epoch", needsApproval ? { call: putDeskCalls.approveDollars(size), label: "Approve demo dollars" } : null, `You deposited ${usd(size)} for put epoch ${desk?.pendingEpoch}.`);
    else if (panel === "withdrawDeposit") void send("withdrawDeposit", putDeskCalls.withdrawDeposit(size), "Withdraw the deposit", null, `You took back ${usd(size)}.`);
    else if (maxCost !== null) void send("buyPuts", putDeskCalls.buyPuts(size, maxCost), "Buy the puts", needsApproval ? { call: putDeskCalls.approveDollars(maxCost), label: "Approve demo dollars" } : null, `You bought puts on ${formatShares(size)} MAG7.`);
  }

  async function submitFirstRecord(target: PutEpoch) {
    setFailure(null);
    try {
      const registry = deployedAddress("registry");
      const record = registry ? await firstRecordAtOrAfter(fundRpc(), registry, target.expiry) : null;
      if (!record) { setFailure("No NAV record at or after expiry has been published yet. It comes with the next US session."); return; }
      void send("submitSettlement", putDeskCalls.submitSettlement(target.id, record), "Submit the settlement record", null, `You submitted the record of ${newYork(record.effectiveAt)} (NAV ${usd(record.navMicros)}).`);
    } catch (error) {
      setFailure(putDeskErrorMessage(error));
    }
  }

  let gate: ReactNode = null;
  if (transact === "blocked") gate = <RegionNotice />;
  else if (!connected || !provider) gate = <><p>Connect wallet to write or buy puts.</p><button type="button" className="grb-button" disabled={connecting} onClick={() => void connect()}><Icon name="wallet" size={17} />{connecting ? "Connecting…" : "Connect wallet"}</button>{message && <p className="grb-caption" role="status">{message}</p>}</>;
  else if (!onTestnet) gate = <><p>{chain ? "Your wallet is on another network. The desk is on Base Sepolia." : "Checking your wallet’s network…"}</p><button type="button" className="grb-button" disabled={switching || !chain} onClick={() => { setSwitching(true); switchToTestnet(provider).catch(() => {}).finally(() => setSwitching(false)); }}>{switching ? "Switching…" : "Switch to Base Sepolia"}</button></>;
  else if (transact !== "ready") gate = <TransactGate address={address} />;
  else if (!account) gate = <p className="grb-caption" role="status">{readFailure ?? "Reading your wallet on Base Sepolia…"}</p>;

  const canStart = desk && desk.pendingCollateral > 0n && (!epoch || epoch.status === "settled" || epoch.status === "voided");
  const expired = live && desk && desk.time >= live.expiry;
  // Only the first record at or after expiry can be submitted (the registry proves it), so once is enough.
  const canSubmit = expired && !live.settlementSubmittedAt;
  const canSettle = expired && live.settlementSubmittedAt > 0 && desk.time >= live.settlementSubmittedAt + PUT_DESK_RULES.challengeSeconds;
  const canVoid = expired && live.settlementSubmittedAt === 0 && desk.time >= live.expiry + PUT_DESK_RULES.voidAfterSeconds;
  const openSteps = ready && !working && (canStart || canSubmit || canSettle || canVoid);
  const unit = panel === "buyPuts" ? "MAG7" : "dUSD";
  const showMax = (micros: bigint) => (panel === "buyPuts" ? `${formatShares(micros)} MAG7` : usd(micros));

  return <div className="grb-calls-desk">
    {readFailure && !desk && <p className="grb-inline-error" role="status">The put desk could not be read right now. <button type="button" className="grb-text-button" onClick={() => setReload(value => value + 1)}>Try again</button></p>}
    <div className="grb-calls-grid">
      {desk ? <PutEpochCard desk={desk} /> : <article className="grb-calls-epoch"><Skeleton width="60%" /><Skeleton width="80%" /></article>}
      <section className="grb-lending-card grb-calls-panel" aria-labelledby="puts-panel-title">
        <header><h3 id="puts-panel-title">Your puts</h3>{desk && <span>Next epoch: {desk.pendingEpoch}</span>}</header>
        {account && <dl className="grb-fund-facts bg-mine">
          <div><dt>Next epoch</dt><dd>{usd(account.pendingDeposit)}</dd></div>
          <div><dt>Locked now</dt><dd>{usd(account.currentDeposit)}</dd></div>
          <div><dt>Puts held</dt><dd>{formatShares(account.currentPuts)} MAG7{live && quote && account.currentPuts > 0n ? ` · paying ${usd(putPayoutFor(account.currentPuts, live.strikeMicros, quote.navMicros))} at today’s NAV` : ""}</dd></div>
        </dl>}
        {gate ? <div className="grb-lending-gate">{gate}</div> : working ? <ol className="grb-tx-steps" aria-live="polite">{steps.map((step, index) => <li key={step.key} className={`is-${step.state}`}>
            <span aria-hidden="true">{step.state === "done" ? <Icon name="check" size={14} /> : index + 1}</span>
            <div><b>{step.label}</b><small>{({ idle: "Next", wallet: "Confirm in your wallet", chain: "Confirming on Base Sepolia…", done: "Done" })[step.state]}</small>{step.hash && <TxLink hash={step.hash}>View transaction</TxLink>}</div>
          </li>)}</ol>
          : account && <>
            <div className="grb-segmented grb-lending-tabs" role="group" aria-label="Action">{PANELS.map(item => <button type="button" key={item.key} aria-pressed={panel === item.key} onClick={() => { setPanel(item.key); setAmount(""); setFailure(null); }}>{item.label}</button>)}</div>
            <div className="grb-lending-amount">
              <label htmlFor="puts-amount" className="grb-sr-only">{panel === "buyPuts" ? "Puts on (MAG7)" : "Amount"}</label>
              <div className="grb-lending-amount-box"><input id="puts-amount" inputMode="decimal" autoComplete="off" value={amount} placeholder="0.00" onChange={event => { setAmount(event.target.value); setFailure(null); }} aria-invalid={Boolean(amount) && Boolean(problem)} aria-describedby="puts-help" /><span className="grb-token-chip">{unit}</span></div>
              <p id="puts-help" className={amount && problem ? "is-problem" : undefined}>{amount && problem ? problem : max === null ? "—" : <>{panel === "deposit" ? "Wallet balance" : panel === "withdrawDeposit" ? "Deposited for the next epoch" : "Left to sell"} <b>{showMax(max)}</b></>}{max !== null && max > 0n && <button type="button" className="grb-lending-max" onClick={() => setAmount(plain(max))}>Max</button>}</p>
            </div>
            {panel === "buyPuts" && cost !== null && !problem && <p className="grb-caption">Premium {usd(cost)} at {premiumUsd(quote!.perShareMicros)} a put; the order allows up to {usd(maxCost!)} if the NAV moves before it is mined.</p>}
            {panel === "deposit" && <p className="grb-caption">Your demo dollars wait for epoch {desk?.pendingEpoch} and can be taken back until it starts. Once it starts they are locked until that epoch settles{size && desk && quote ? `; at today’s NAV they would secure puts on about ${formatShares(capacityFor(size, putStrikeFor(quote.navMicros, desk.terms.strikeBps)))} MAG7` : ""}.</p>}
            <GasNotice address={address} gasWei={account.gasWei} onFunded={() => setReload(value => value + 1)} />
            {needsApproval && !problem && <p className="grb-caption">Two wallet confirmations: approve this exact amount, then send.</p>}
            <button type="button" className="grb-button grb-lending-submit" disabled={Boolean(problem)} onClick={runPanel}>{PANELS.find(item => item.key === panel)!.label} <Icon name="arrow" size={17} /></button>
          </>}
        {failure && <p ref={failureRef} tabIndex={-1} className="grb-inline-error" role="alert">{failure}</p>}
        {done && !working && <p className="grb-lending-done" role="status"><Icon name="check" size={18} /><span>{done.text} <TxLink hash={done.hash} /></span></p>}
        {account && account.claims.length > 0 && !working && <div className="grb-calls-claims"><h4>Ready to claim</h4><ul>{account.claims.map(item => <li key={item.epoch}>
          <span>Put epoch {item.epoch}: {usd(item.collateral + item.dollars)}{item.collateral > 0n && item.dollars > 0n ? ` (${usd(item.collateral)} of collateral and ${usd(item.dollars)})` : ""}</span>
          <span className="grb-lending-row-actions">
            <button type="button" className="grb-small-button is-primary" onClick={() => void send("claim", putDeskCalls.claim(item.epoch), `Claim from put epoch ${item.epoch}`, null, `You claimed from put epoch ${item.epoch}.`)}>Claim</button>
            {item.collateral > 0n && <button type="button" className="grb-small-button" onClick={() => void send("claimAndDeposit", putDeskCalls.claimAndDeposit(item.epoch), `Claim and deposit for epoch ${desk?.pendingEpoch}`, null, `You claimed from put epoch ${item.epoch} and deposited the collateral again.`)}>Claim and deposit again</button>}
          </span></li>)}</ul></div>}
        {openSteps && <div className="grb-calls-claims"><h4>Open to anyone</h4><ul>
          {canStart && <li><span>Start put epoch {desk!.pendingEpoch} with {usd(desk!.pendingCollateral)} of collateral</span><button type="button" className="grb-small-button" onClick={() => void send("startEpoch", putDeskCalls.startEpoch(), `Start put epoch ${desk!.pendingEpoch}`, null, `You started put epoch ${desk!.pendingEpoch}.`)}>Start</button></li>}
          {canSubmit && live && <li><span>Submit the first NAV record at or after expiry</span><button type="button" className="grb-small-button" onClick={() => void submitFirstRecord(live)}>Submit</button></li>}
          {canSettle && live && <li><span>Settle put epoch {live.id}</span><button type="button" className="grb-small-button" onClick={() => void send("settle", putDeskCalls.settle(live.id), `Settle put epoch ${live.id}`, null, `You settled put epoch ${live.id}.`)}>Settle</button></li>}
          {canVoid && live && <li><span>No record came within 14 days: void put epoch {live.id}</span><button type="button" className="grb-small-button" onClick={() => void send("voidEpoch", putDeskCalls.voidEpoch(live.id), `Void put epoch ${live.id}`, null, `You voided put epoch ${live.id}.`)}>Void</button></li>}
        </ul></div>}
      </section>
    </div>
    <section aria-labelledby="puts-history-title"><details className="bg-fold">
      <summary><h2 id="puts-history-title">Settled put epochs</h2>{desk && <span className="bg-fold-tag">{desk.history.length}</span>}</summary>
      <p className="grb-caption">Each one checked against the NAV registry’s own records on Base Sepolia when you ask.</p>
      {desk ? <PutHistory history={desk.history} /> : <Skeleton width="70%" />}
      <p className="bg-fold-link">{deployedAddress("putDesk") && <a className="grb-inline-tx" href={fundExplorer.address(deployedAddress("putDesk")!)} target="_blank" rel="noreferrer">View the put desk on Base Sepolia<Icon name="external" size={12} /><span className="grb-sr-only"> (opens in a new tab)</span></a>}</p>
    </details></section>
  </div>;
}

/** The Puts tab of the options desk: the put desk while deployed, its honest state while not, and the pricing explainer either way. */
export function CashSecuredPutsTab({ deployed }: { deployed: boolean }) {
  const [terms, setTerms] = useState<PutDeskTerms>(PUT_DESK_TERMS);
  const [live, setLive] = useState<{ startNavMicros: bigint; strikeMicros: bigint } | null>(null);
  useEffect(() => {
    if (!deployed) return;
    let cancelled = false;
    readPutDesk(null).then(({ desk }) => {
      if (cancelled) return;
      setTerms(desk.terms);
      if (desk.current?.status === "live") setLive({ startNavMicros: desk.current.startNavMicros, strikeMicros: desk.current.strikeMicros });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [deployed]);
  return <>
    {deployed ? <PutDeskSection /> : <NotDeployedNotice what="The MAG7 cash-secured put desk" />}
    <PutPricingExplainer terms={terms} live={live} />
    <PutDeskTerms terms={terms} />
  </>;
}

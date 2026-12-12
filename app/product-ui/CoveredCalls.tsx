"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatUsdMicros } from "@/lib/nav-display";
import { DEMO_ORDER_EVENT, formatShares, parseShares, formatSharesShort } from "@/lib/demo/format";
import { FUND_WALLET_CHAIN, fundExplorer, fundRpc, simulateFundCall, type TransactionCall } from "@/lib/stocks/fund";
import {
  CALL_DESK_RULES, CALL_DESK_TERMS, callDeskCalls, callDeskErrorMessage, checkPremium, checkSettlement, deskFilled, firstRecordAtOrAfter, payoffCurve, payoutFor,
  premiumCost, premiumPerShareMicros, premiumYield, readCallDesk, strikeFor, withPremiumSlippage,
  type CallDeskAccount, type CallDeskState, type CallDeskTerms, type CallEpoch, type DeskAction, type SettlementCheck,
} from "@/lib/calls/desk";
import { deployedAddress } from "@/lib/deployment";
import { Icon, Skeleton } from "./Icons";
import GasNotice from "./GasNotice";
import { useMarket } from "./MarketProvider";
import { useWalletAccount } from "./WalletAccount";
import { NotDeployedNotice } from "./NotDeployed";
import { TxLink, sendFromWallet, switchToTestnet, useWalletChain, useWalletProvider } from "./WalletInvest";
import { approveThenAct, batchedLabel, usesSendCalls } from "./WalletBatch";
import { RegionNotice, TransactGate } from "./Eligibility";
import { useTransactState } from "./ClientConfig";
import { ChartHead, useWidth } from "./ChartParts";

// Covered calls on MAG7 (contracts/GrabitCallDesk.sol): MAG7 holders deposit shares for a weekly
// epoch and receive the premiums of the calls the desk sells on them; anyone buys those calls with
// demo dollars at the Black–Scholes price the contract computes, which the page recomputes.
// Demo dollars and MAG7 have no value.

const usd = (micros: bigint) => formatUsdMicros(micros < 0n ? -micros : micros, 2);
// A strike is fixed to the micro on chain: four decimals, so $102.6072 is not shown as $102.60.
const strikeUsd = (micros: bigint) => formatUsdMicros(micros, 4);
const signedUsd = (micros: bigint) => `${micros < 0n ? "−" : "+"}${usd(micros)}`;
const premiumUsd = (micros: bigint) => formatUsdMicros(micros, 4);
const percent = (fraction: number, digits = 2) => `${(fraction * 100).toFixed(digits)}%`;

/** A moment in New York time, as the US session is counted. */
export function newYork(seconds: number): string {
  if (!seconds) return "—";
  return `${new Date(seconds * 1000).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })} New York`;
}

/** Six-decimal micros as plain input text. */
export const plain = (micros: bigint) => {
  const fraction = (micros % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${micros / 1_000_000n}.${fraction}` : `${micros / 1_000_000n}`;
};

export const parseUsdInput = (input: string): bigint | null => {
  const text = input.trim().replace(/^\$/, "").replaceAll(",", "");
  if (!/^\d+(\.\d{0,6})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
};

// ---- The NAV the explainer starts from ----

export type NavPreview =
  | { state: "live" | "stale"; navMicros: bigint; asOf: string; source: string }
  | { state: "unavailable"; reason: string };

/** The newest MAG7 NAV the page has: the Base Sepolia record, else the latest computed from the Base feeds. */
export function useNavPreview(): NavPreview | null {
  const { data, error, loading, now } = useMarket();
  if (!data) return loading && !error ? null : { state: "unavailable", reason: error || "The MAG7 NAV could not be read right now." };
  const recorded = data.onchain?.effectiveAt ? { navMicros: BigInt(data.onchain.navPerShareMicros), asOf: data.onchain.effectiveAt, source: "The latest record on Base Sepolia" } : null;
  const composition = data.latest?.composition ?? null;
  const computed = composition ? { navMicros: BigInt(composition.navPerShareMicros), asOf: composition.asOf, source: "Computed from the Coinbase Chainlink NAV feeds on Base; not recorded on Base Sepolia" } : null;
  const pick = recorded && (!computed || Date.parse(recorded.asOf) >= Date.parse(computed.asOf)) ? recorded : computed;
  if (!pick) return { state: "unavailable", reason: "No MAG7 NAV has been computed yet." };
  const age = now > 0 ? now - Date.parse(pick.asOf) : 0;
  return { state: age > 15 * 60_000 ? "stale" : "live", ...pick };
}

// ---- The payoff chart ----

/** Profit or loss per share at expiry, against the settlement NAV: holding MAG7, depositing it in the desk, and buying one call. */
export function PayoffChart({ startNavMicros, strikeMicros, premiumMicros }: { startNavMicros: bigint; strikeMicros: bigint; premiumMicros: bigint }) {
  const [plotRef, width] = useWidth(640);
  const W = width;
  const H = 260;
  const top = 18;
  const bottom = 30;
  const left = 56;
  const points = useMemo(() => payoffCurve(startNavMicros, strikeMicros, premiumMicros), [startNavMicros, strikeMicros, premiumMicros]);
  const pnl = points.map(point => ({ nav: point.navMicros, hold: point.holdMicros - startNavMicros, deposit: point.depositMicros - startNavMicros, call: point.callMicros }));
  const values = pnl.flatMap(point => [point.hold, point.deposit, point.call]).map(Number);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low || 1;
  const first = Number(points[0].navMicros);
  const last = Number(points[points.length - 1].navMicros);
  const x = (nav: bigint | number) => left + (Number(nav) - first) / (last - first) * (W - left - 8);
  const y = (value: bigint | number) => top + (high - Number(value)) / span * (H - top - bottom);
  const path = (key: "hold" | "deposit" | "call") => pnl.map((point, index) => `${index ? "L" : "M"}${x(point.nav).toFixed(1)},${y(point[key]).toFixed(1)}`).join(" ");
  const ticks = [0.8, 0.9, 1, 1.1, 1.2].map(move => Number(startNavMicros) * move);
  const levels = [low, 0, high].filter((value, index, all) => all.indexOf(value) === index);
  const depositCap = premiumMicros + strikeMicros - startNavMicros;
  return <figure className="grb-calls-chart" aria-labelledby="calls-payoff-title">
    <ChartHead id="calls-payoff-title" title="What a share is worth at expiry" question="Explain the covered call payoff chart: holding MAG7, depositing it in the call desk, and buying one call, at the strike and premium shown." />
    <ul className="grb-lq-legend">
      <li><i className="is-line-held" aria-hidden="true" />Hold MAG7</li>
      <li><i className="is-line-pool" aria-hidden="true" />Deposit in the desk (call sold)</li>
      <li><i className="grb-calls-legend-call" aria-hidden="true" />Buy one call</li>
    </ul>
    <div className="grb-lq-plot" ref={plotRef}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Profit or loss per share at expiry, by the settlement NAV from ${usd(points[0].navMicros)} to ${usd(points[points.length - 1].navMicros)}. A deposit keeps the premium and gains up to the strike of ${strikeUsd(strikeMicros)}, at most ${signedUsd(depositCap)} a share; one call costs ${premiumUsd(premiumMicros)} and pays what the NAV ends above the strike.`}>
        {levels.map(level => <g key={level}><line className={level === 0 ? "grb-calls-zero" : "grb-lq-base"} x1={left} x2={W - 8} y1={y(level)} y2={y(level)} /><text className="grb-lq-tick" x={left - 6} y={y(level) + 4} textAnchor="end">{level === 0 ? "$0" : signedUsd(BigInt(Math.round(level)))}</text></g>)}
        <line className="grb-income-strike" x1={x(strikeMicros)} x2={x(strikeMicros)} y1={top} y2={H - bottom} />
        <text className="grb-lq-tick" x={x(strikeMicros) + 4} y={top + 10}>Strike {strikeUsd(strikeMicros)}</text>
        <path className="grb-calls-hold" d={path("hold")} />
        <path className="grb-calls-deposit" d={path("deposit")} />
        <path className="grb-calls-call" d={path("call")} />
        {ticks.map(tick => <text key={tick} className="grb-lq-tick" x={x(tick)} y={H - 9} textAnchor="middle">{usd(BigInt(Math.round(tick)))}</text>)}
      </svg>
    </div>
    <p className="grb-caption grb-lq-note">At the settlement NAV on the axis, per MAG7 share, against the NAV the epoch started at. Above the strike a deposit stops gaining: the call’s buyer takes MAG7 worth the rest.</p>
  </figure>;
}

// ---- The pricing explainer ----

/** How a week's call is priced and what it pays, from the latest NAV (or one the reader types), recomputed in the browser. */
function PricingExplainer({ terms, live }: { terms: CallDeskTerms; live: { startNavMicros: bigint; strikeMicros: bigint } | null }) {
  const preview = useNavPreview();
  const [typed, setTyped] = useState("");
  const typedNav = typed ? parseUsdInput(typed) : null;
  const previewNav = preview && preview.state !== "unavailable" ? preview.navMicros : null;
  const nav = typed ? typedNav : live?.startNavMicros ?? previewNav;
  const strike = nav && nav > 0n ? (live && !typed ? live.strikeMicros : strikeFor(nav, terms.strikeBps)) : null;
  const premium = nav && strike ? premiumPerShareMicros(nav, strike, CALL_DESK_RULES.epochSeconds, terms) : null;
  const yieldNow = nav && premium !== null ? premiumYield(premium, nav) : null;
  const status = typed ? null
    : live ? <span className="grb-badge">Live epoch</span>
    : !preview ? <span className="grb-badge">Loading…</span>
    : preview.state === "unavailable" ? <span className="grb-badge is-muted">UNAVAILABLE</span>
    : <span className="grb-badge">{preview.state === "live" ? "LIVE" : "STALE"}</span>;
  const wait = <Skeleton width={72} />;
  const figure = (value: ReactNode) => (nav === null ? (preview === null && !typed ? wait : "—") : value);

  return <section className="grb-income-section grb-calls-explainer" aria-labelledby="calls-pricing-title">
    <header className="grb-section-heading"><div><h2 id="calls-pricing-title">How a week’s call is priced</h2><p>Black–Scholes at {percent(terms.volatility, 0)} volatility and a {percent(terms.rate, 0)} rate a year, the way the desk computes it on chain, recomputed here in your browser.</p></div>{status}</header>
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
      <article><span>Strike</span><strong>{figure(strike !== null ? usd(strike) : "—")}</strong><small>{terms.strikeBps / 100}% above the starting NAV</small></article>
      <article><span>Premium per share</span><strong>{figure(premium !== null ? usd(premium) : "—")}</strong><small>For a call that expires in 7 days</small></article>
      <article><span>Premium for a week</span><strong>{figure(yieldNow ? percent(yieldNow.week) : "—")}</strong><small>Of the starting NAV, for this week only, in demo dollars</small></article>
      <article><span>Cap on a deposit’s gain</span><strong>{figure(strike !== null && premium !== null && nav ? percent(Number((strike - nav + premium) * 1_000_000n / nav) / 1e6) : "—")}</strong><small>The premium and the rise up to the strike</small></article>
    </div>
    {nav !== null && strike !== null && premium !== null ? <PayoffChart startNavMicros={nav} strikeMicros={strike} premiumMicros={premium} /> : null}
    <p className="grb-caption">The premium is what one call on one MAG7 share costs when the epoch starts; a call bought later is priced again at the NAV and the time left then. It is a model price at a volatility fixed when the desk was deployed, not a market quote. Demo dollars and MAG7 have no value.</p>
  </section>;
}

// ---- How it works ----

function DeskTerms({ terms }: { terms: CallDeskTerms }) {
  return <details className="grb-lending-market bg-fold">
    <summary className="grb-section-heading"><div><h2 id="calls-terms-title">How the desk works</h2><p>Every rule is in the contract, and nobody can change it after deployment.</p></div></summary>
    <ol className="grb-calls-steps">
      <li><b>Deposit MAG7</b><span>Deposits wait for the next epoch and can be taken back until it starts.</span></li>
      <li><b>The epoch starts</b><span>Anyone can start it once the last one has settled. The strike is set {terms.strikeBps / 100}% above the latest NAV record, which must be under an hour old; the calls expire 7 days later.</span></li>
      <li><b>Calls are sold</b><span>Anyone buys calls with demo dollars, up to the MAG7 deposited, until a day before expiry, at the Black–Scholes price of that moment. The premiums go to the depositors.</span></li>
      <li><b>Settlement</b><span>The calls settle against the first MAG7 NAV record at or after expiry. Records are taken only during the US session, so an expiry on a weekend, a holiday or overnight settles on the next session’s first record.</span></li>
      <li><b>Claim</b><span>Each call pays MAG7 worth the NAV above the strike. Depositors get the rest of their MAG7 back with their share of every premium, or deposit it again for the next epoch.</span></li>
    </ol>
    <dl className="grb-fund-facts">
      <div><dt>Epoch</dt><dd>7 days from its start</dd></div>
      <div><dt>Strike</dt><dd>{terms.strikeBps / 100}% above the starting NAV</dd></div>
      <div><dt>Volatility and rate</dt><dd>{percent(terms.volatility, 0)} and {percent(terms.rate, 0)} a year, fixed</dd></div>
      <div><dt>Sales close</dt><dd>A day before expiry</dd></div>
      <div><dt>Settlement record</dt><dd>The first at or after expiry, proved by the NAV registry; the epoch settles 2 hours after a valid first record is submitted</dd></div>
      <div><dt>If no record comes</dt><dd>After 14 days anyone can void the epoch: premiums go back to buyers, MAG7 to depositors</dd></div>
      <div><dt>Administrator</dt><dd>None. No owner, no pause, no setter</dd></div>
    </dl>
  </details>;
}

// ---- The live desk ----

type Step = { key: "approve" | "action"; label: string; state: "idle" | "wallet" | "chain" | "done"; hash?: string };
type Panel = "deposit" | "withdrawDeposit" | "buyCalls";
const PANELS: Array<{ key: Panel; label: string }> = [{ key: "deposit", label: "Deposit MAG7" }, { key: "withdrawDeposit", label: "Withdraw deposit" }, { key: "buyCalls", label: "Buy calls" }];

function EpochCard({ desk }: { desk: CallDeskState }) {
  const epoch = desk.current;
  if (!epoch) return <article className="grb-calls-epoch"><h3>No epoch has started yet</h3><p className="grb-caption">The first starts once MAG7 is deposited and someone starts it while the NAV record is under an hour old.</p></article>;
  const quote = desk.quote;
  const left = epoch.expiry - desk.time;
  const check = quote && quote.perShareMicros !== null ? checkPremium(quote.perShareMicros, quote.navMicros, epoch.strikeMicros, left, desk.terms) : null;
  const status = epoch.status === "live" ? (left > 0 ? "Live" : epoch.settlementSubmittedAt ? "Settling" : "Expired, waiting for a record") : epoch.status === "settled" ? "Settled" : "Voided";
  return <article className="grb-calls-epoch">
    <header><h3>Epoch {epoch.id}</h3><span className="grb-badge">{status}</span></header>
    <div className="bg-epoch">
      <div className="bg-epoch-strike"><strong title={strikeUsd(epoch.strikeMicros)}>{usd(epoch.strikeMicros)}</strong><span>strike</span></div>
      <div className="bg-epoch-bar" role="img" aria-label={`Calls sold: ${formatShares(epoch.soldShares)} of ${formatShares(epoch.depositedShares)} MAG7`}><i style={{ width: `${epoch.depositedShares > 0n ? Number(epoch.soldShares * 1000n / epoch.depositedShares) / 10 : 0}%` }} /></div>
      <div className="bg-epoch-sold"><span>{formatSharesShort(epoch.soldShares, 2)} / {formatSharesShort(epoch.depositedShares, 2)} MAG7 sold</span><b>{usd(epoch.premiumsMicros)} premiums</b></div>
      <p className="bg-epoch-meta">{newYork(epoch.expiry)}</p>
    </div>
    <details className="bg-fold bg-fold-inline bg-terms"><summary>Epoch terms</summary><dl className="grb-fund-facts">
      <div><dt>Strike</dt><dd>{strikeUsd(epoch.strikeMicros)}<small> from a NAV of {usd(epoch.startNavMicros)}</small></dd></div>
      <div><dt>Expiry</dt><dd>{newYork(epoch.expiry)}</dd></div>
      <div><dt>Deposited</dt><dd>{formatShares(epoch.depositedShares)} MAG7</dd></div>
      <div><dt>Calls sold</dt><dd>{formatShares(epoch.soldShares)} MAG7 · {formatShares(epoch.depositedShares - epoch.soldShares)} left</dd></div>
      <div><dt>Premiums</dt><dd>{usd(epoch.premiumsMicros)}</dd></div>
      <div><dt>Premium at the start</dt><dd>{premiumUsd(epoch.startPremiumMicros)} a share</dd></div>
    </dl></details>
    {epoch.status === "live" && left > 0 && <div className="grb-calls-quote" role="status">
      {quote && quote.perShareMicros !== null && check ? <>
        <p><b>One call now: {premiumUsd(quote.perShareMicros)}</b> at a NAV of {usd(quote.navMicros)} ({newYork(quote.navEffectiveAt)}), {Math.floor(left / 3600)} hours to expiry, as the contract computes it.</p>
        <p className={check.matches ? "grb-calls-match" : "grb-inline-error"}><Icon name={check.matches ? "check" : "info"} size={15} />Recomputed in your browser: {premiumUsd(check.recomputedMicros)}. {check.matches ? "It matches." : "It does not match. Do not buy until this is explained."}</p>
      </> : <p>{quote?.perShareMicros === null ? quote.reason : "Reading the price…"}</p>}
    </div>}
    {epoch.settlementSubmittedAt > 0 && <p className="grb-caption">Settlement record: NAV {usd(epoch.settlementNavMicros)} at {newYork(epoch.settlementEffectiveAt)}{epoch.status === "live" ? `, the first at or after expiry by the NAV registry; the epoch can settle from ${newYork(epoch.settlementSubmittedAt + CALL_DESK_RULES.challengeSeconds)}.` : `; the calls paid ${formatShares(epoch.payoutShares)} MAG7.`}</p>}
  </article>;
}

function SettledHistory({ history }: { history: CallEpoch[] }) {
  const [checks, setChecks] = useState<Record<number, SettlementCheck | "checking">>({});
  if (!history.length) return <p className="grb-lending-empty">No epoch has settled yet.</p>;
  const verify = (epoch: CallEpoch) => {
    setChecks(current => ({ ...current, [epoch.id]: "checking" }));
    void checkSettlement(epoch).then(result => setChecks(current => ({ ...current, [epoch.id]: result })));
  };
  return <div className="grb-data-table-scroll"><table className="grb-table">
    <thead><tr><th scope="col">Epoch</th><th scope="col">Strike</th><th scope="col">Expiry</th><th scope="col">Settled at</th><th scope="col">Calls paid</th><th scope="col">Premiums</th><th scope="col">First record after expiry</th></tr></thead>
    <tbody>{history.map(epoch => {
      const check = checks[epoch.id];
      return <tr key={epoch.id}>
        <th scope="row">{epoch.id}</th>
        <td>{strikeUsd(epoch.strikeMicros)}</td>
        <td>{newYork(epoch.expiry)}</td>
        <td>{epoch.status === "voided" ? "Voided: no record came" : <>{usd(epoch.settlementNavMicros)}<small> {newYork(epoch.settlementEffectiveAt)}</small></>}</td>
        <td>{epoch.status === "voided" ? "—" : `${formatShares(epoch.payoutShares)} MAG7`}</td>
        <td>{usd(epoch.premiumsMicros)}</td>
        <td>{epoch.status === "voided" ? "—" : !check ? <button type="button" className="grb-small-button" onClick={() => verify(epoch)}>Check</button>
          : check === "checking" ? "Reading the registry…" : check.state === "match" ? <span className="grb-calls-match"><Icon name="check" size={14} />Matches the registry</span>
          : check.state === "mismatch" ? <span className="grb-inline-error">Does not match</span> : check.reason}</td>
      </tr>;
    })}</tbody>
  </table></div>;
}

function CallDeskSection() {
  const provider = useWalletProvider();
  const { address, source, busy: connecting, message, connect } = useWalletAccount();
  const connected = source === "wallet" && Boolean(address);
  const transact = useTransactState(address);
  const chain = useWalletChain(provider, connected ? address : "");
  const onTestnet = chain === FUND_WALLET_CHAIN.chainId;
  const ready = Boolean(provider) && connected && onTestnet && transact === "ready";
  const owner = ready ? address : null;

  const [snapshot, setSnapshot] = useState<{ owner: string | null; desk: CallDeskState; account: CallDeskAccount | null } | null>(null);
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
    readCallDesk(owner, { minBlock: watermark })
      .then(result => { if (!cancelled) { setSnapshot({ owner, ...result }); setReadFailure(null); } })
      .catch(error => { if (!cancelled) setReadFailure(callDeskErrorMessage(error)); });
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
  const size = parseShares(amount);
  const available = live ? live.depositedShares - live.soldShares : 0n;
  const cost = panel === "buyCalls" && quote && size ? premiumCost(size, quote.perShareMicros) : null;
  const maxCost = cost !== null ? withPremiumSlippage(cost) : null;
  const max = !account ? null : panel === "deposit" ? account.sharesMicros : panel === "withdrawDeposit" ? account.pendingDeposit : available;
  const problem = !account || !desk ? null
    : size === null || size === 0n ? "Enter an amount of MAG7."
    : panel === "deposit" && size > account.sharesMicros ? (account.sharesMicros === 0n ? "This wallet holds no MAG7 yet. Buy some on the MAG7 page first." : "That is more MAG7 than this wallet holds.")
    : panel === "withdrawDeposit" && size > account.pendingDeposit ? `You have ${formatShares(account.pendingDeposit)} MAG7 deposited for the next epoch.`
    : panel === "buyCalls" && !live ? "No epoch is live right now."
    : panel === "buyCalls" && !quote ? (desk.quote?.perShareMicros === null ? desk.quote.reason : "Reading the price…")
    : panel === "buyCalls" && size > available ? `The desk has calls on ${formatShares(available)} MAG7 left this epoch.`
    : panel === "buyCalls" && maxCost !== null && maxCost > account.dollarsMicros ? "That costs more demo dollars than this wallet holds."
    : panel === "buyCalls" && cost === 0n ? "That buys too few calls to cost anything. Enter a larger amount."
    : null;
  const approveFor = panel === "deposit" ? size : panel === "buyCalls" ? maxCost : null;
  const allowance = !account ? 0n : panel === "deposit" ? account.shareAllowanceMicros : account.dollarAllowanceMicros;
  const needsApproval = approveFor !== null && allowance < approveFor;

  async function send(action: DeskAction, request: TransactionCall, label: string, approval: { call: TransactionCall; label: string } | null, text: string) {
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
      if (receipt.status !== "success" || !deskFilled(receipt, action)) throw new Error("The transaction did not go through on Base Sepolia. See it on Basescan.");
      mark("action", "done");
      setDone({ text, hash });
      setAmount("");
      setWatermark(current => Math.max(current, receipt.block));
      window.dispatchEvent(new CustomEvent(DEMO_ORDER_EVENT, { detail: { block: receipt.block } }));
    } catch (error) {
      setFailure(callDeskErrorMessage(error));
      setWatermark(current => Math.max(current, block));
      setReload(value => value + 1);
    } finally {
      setWorking(false);
    }
  }

  function runPanel() {
    if (!account || size === null || problem) return;
    if (panel === "deposit") void send("deposit", callDeskCalls.deposit(size), "Deposit MAG7 for the next epoch", needsApproval ? { call: callDeskCalls.approveShares(size), label: "Approve MAG7" } : null, `You deposited ${formatShares(size)} MAG7 for epoch ${desk?.pendingEpoch}.`);
    else if (panel === "withdrawDeposit") void send("withdrawDeposit", callDeskCalls.withdrawDeposit(size), "Withdraw the deposit", null, `You took back ${formatShares(size)} MAG7.`);
    else if (maxCost !== null) void send("buyCalls", callDeskCalls.buyCalls(size, maxCost), "Buy the calls", needsApproval ? { call: callDeskCalls.approveDollars(maxCost), label: "Approve demo dollars" } : null, `You bought calls on ${formatShares(size)} MAG7.`);
  }

  async function submitFirstRecord(target: CallEpoch) {
    setFailure(null);
    try {
      const registry = deployedAddress("registry");
      const record = registry ? await firstRecordAtOrAfter(fundRpc(), registry, target.expiry) : null;
      if (!record) { setFailure("No NAV record at or after expiry has been published yet. It comes with the next US session."); return; }
      void send("submitSettlement", callDeskCalls.submitSettlement(target.id, record), "Submit the settlement record", null, `You submitted the record of ${newYork(record.effectiveAt)} (NAV ${usd(record.navMicros)}).`);
    } catch (error) {
      setFailure(callDeskErrorMessage(error));
    }
  }

  let gate: ReactNode = null;
  if (transact === "blocked") gate = <RegionNotice />;
  else if (!connected || !provider) gate = <><p>Connect wallet to deposit MAG7 or buy calls.</p><button type="button" className="grb-button" disabled={connecting} onClick={() => void connect()}><Icon name="wallet" size={17} />{connecting ? "Connecting…" : "Connect wallet"}</button>{message && <p className="grb-caption" role="status">{message}</p>}</>;
  else if (!onTestnet) gate = <><p>{chain ? "Your wallet is on another network. The desk is on Base Sepolia." : "Checking your wallet’s network…"}</p><button type="button" className="grb-button" disabled={switching || !chain} onClick={() => { setSwitching(true); switchToTestnet(provider).catch(() => {}).finally(() => setSwitching(false)); }}>{switching ? "Switching…" : "Switch to Base Sepolia"}</button></>;
  else if (transact !== "ready") gate = <TransactGate address={address} />;
  else if (!account) gate = <p className="grb-caption" role="status">{readFailure ?? "Reading your wallet on Base Sepolia…"}</p>;

  // Steps of the epoch anyone may take, when they are due.
  const canStart = desk && desk.pendingDeposited > 0n && (!epoch || epoch.status === "settled" || epoch.status === "voided");
  const expired = live && desk && desk.time >= live.expiry;
  // Only the first record at or after expiry can be submitted (the registry proves it), so once is enough.
  const canSubmit = expired && !live.settlementSubmittedAt;
  const canSettle = expired && live.settlementSubmittedAt > 0 && desk.time >= live.settlementSubmittedAt + CALL_DESK_RULES.challengeSeconds;
  const canVoid = expired && live.settlementSubmittedAt === 0 && desk.time >= live.expiry + CALL_DESK_RULES.voidAfterSeconds;
  const openSteps = ready && !working && (canStart || canSubmit || canSettle || canVoid);

  return <div className="grb-calls-desk">
    {readFailure && !desk && <p className="grb-inline-error" role="status">The covered call desk could not be read right now. <button type="button" className="grb-text-button" onClick={() => setReload(value => value + 1)}>Try again</button></p>}
    <div className="grb-calls-grid">
      {desk ? <EpochCard desk={desk} /> : <article className="grb-calls-epoch"><Skeleton width="60%" /><Skeleton width="80%" /></article>}
      <section className="grb-lending-card grb-calls-panel" aria-labelledby="calls-panel-title">
        <header><h3 id="calls-panel-title">Your covered calls</h3>{desk && <span>Next epoch: {desk.pendingEpoch}</span>}</header>
        {account && <dl className="grb-fund-facts bg-mine">
          <div><dt>Next epoch</dt><dd>{formatShares(account.pendingDeposit)} MAG7</dd></div>
          <div><dt>Locked now</dt><dd>{formatShares(account.currentDeposit)} MAG7</dd></div>
          <div><dt>Calls held</dt><dd>{formatShares(account.currentCalls)} MAG7{live && quote && account.currentCalls > 0n ? ` · paying ${formatShares(payoutFor(account.currentCalls, live.strikeMicros, quote.navMicros))} MAG7 at today’s NAV` : ""}</dd></div>
        </dl>}
        {gate ? <div className="grb-lending-gate">{gate}</div> : working ? <ol className="grb-tx-steps" aria-live="polite">{steps.map((step, index) => <li key={step.key} className={`is-${step.state}`}>
            <span aria-hidden="true">{step.state === "done" ? <Icon name="check" size={14} /> : index + 1}</span>
            <div><b>{step.label}</b><small>{({ idle: "Next", wallet: "Confirm in your wallet", chain: "Confirming on Base Sepolia…", done: "Done" })[step.state]}</small>{step.hash && <TxLink hash={step.hash}>View transaction</TxLink>}</div>
          </li>)}</ol>
          : account && <>
            <div className="grb-segmented grb-lending-tabs" role="group" aria-label="Action">{PANELS.map(item => <button type="button" key={item.key} aria-pressed={panel === item.key} onClick={() => { setPanel(item.key); setAmount(""); setFailure(null); }}>{item.label}</button>)}</div>
            <div className="grb-lending-amount">
              <label htmlFor="calls-amount" className="grb-sr-only">{panel === "buyCalls" ? "Calls on (MAG7)" : "Amount"}</label>
              <div className="grb-lending-amount-box"><input id="calls-amount" inputMode="decimal" autoComplete="off" value={amount} placeholder="0.00" onChange={event => { setAmount(event.target.value); setFailure(null); }} aria-invalid={Boolean(amount) && Boolean(problem)} aria-describedby="calls-help" /><span className="grb-token-chip">MAG7</span></div>
              <p id="calls-help" className={amount && problem ? "is-problem" : undefined}>{amount && problem ? problem : max === null ? "—" : <>{panel === "deposit" ? "Wallet balance" : panel === "withdrawDeposit" ? "Deposited for the next epoch" : "Left to sell"} <b>{formatShares(max)} MAG7</b></>}{max !== null && max > 0n && <button type="button" className="grb-lending-max" onClick={() => setAmount(plain(max))}>Max</button>}</p>
            </div>
            {panel === "buyCalls" && cost !== null && !problem && <p className="grb-caption">Premium {usd(cost)} at {premiumUsd(quote!.perShareMicros)} a call; the order allows up to {usd(maxCost!)} if the NAV moves before it is mined.</p>}
            {panel === "deposit" && <p className="grb-caption">Your MAG7 waits for epoch {desk?.pendingEpoch} and can be taken back until it starts. Once it starts, it is locked until that epoch settles.</p>}
            <GasNotice address={address} gasWei={account.gasWei} onFunded={() => setReload(value => value + 1)} />
            {needsApproval && !problem && <p className="grb-caption">Two wallet confirmations: approve this exact amount, then send.</p>}
            <button type="button" className="grb-button grb-lending-submit" disabled={Boolean(problem)} onClick={runPanel}>{PANELS.find(item => item.key === panel)!.label} <Icon name="arrow" size={17} /></button>
          </>}
        {failure && <p ref={failureRef} tabIndex={-1} className="grb-inline-error" role="alert">{failure}</p>}
        {done && !working && <p className="grb-lending-done" role="status"><Icon name="check" size={18} /><span>{done.text} <TxLink hash={done.hash} /></span></p>}
        {account && account.claims.length > 0 && !working && <div className="grb-calls-claims"><h4>Ready to claim</h4><ul>{account.claims.map(item => <li key={item.epoch}>
          <span>Epoch {item.epoch}: {formatShares(item.shares)} MAG7{item.dollars > 0n ? ` and ${usd(item.dollars)}` : ""}</span>
          <span className="grb-lending-row-actions">
            <button type="button" className="grb-small-button is-primary" onClick={() => void send("claim", callDeskCalls.claim(item.epoch), `Claim from epoch ${item.epoch}`, null, `You claimed from epoch ${item.epoch}.`)}>Claim</button>
            {item.shares > 0n && <button type="button" className="grb-small-button" onClick={() => void send("claimAndDeposit", callDeskCalls.claimAndDeposit(item.epoch), `Claim and deposit for epoch ${desk?.pendingEpoch}`, null, `You claimed from epoch ${item.epoch} and deposited the MAG7 again.`)}>Claim and deposit again</button>}
          </span></li>)}</ul></div>}
        {openSteps && <div className="grb-calls-claims"><h4>Open to anyone</h4><ul>
          {canStart && <li><span>Start epoch {desk!.pendingEpoch} with {formatShares(desk!.pendingDeposited)} MAG7 deposited</span><button type="button" className="grb-small-button" onClick={() => void send("startEpoch", callDeskCalls.startEpoch(), `Start epoch ${desk!.pendingEpoch}`, null, `You started epoch ${desk!.pendingEpoch}.`)}>Start</button></li>}
          {canSubmit && live && <li><span>Submit the first NAV record at or after expiry</span><button type="button" className="grb-small-button" onClick={() => void submitFirstRecord(live)}>Submit</button></li>}
          {canSettle && live && <li><span>Settle epoch {live.id}</span><button type="button" className="grb-small-button" onClick={() => void send("settle", callDeskCalls.settle(live.id), `Settle epoch ${live.id}`, null, `You settled epoch ${live.id}.`)}>Settle</button></li>}
          {canVoid && live && <li><span>No record came within 14 days: void epoch {live.id}</span><button type="button" className="grb-small-button" onClick={() => void send("voidEpoch", callDeskCalls.voidEpoch(live.id), `Void epoch ${live.id}`, null, `You voided epoch ${live.id}.`)}>Void</button></li>}
        </ul></div>}
      </section>
    </div>
    <section aria-labelledby="calls-history-title"><details className="bg-fold">
      <summary><h2 id="calls-history-title">Settled epochs</h2>{desk && <span className="bg-fold-tag">{desk.history.length}</span>}</summary>
      <p className="grb-caption">Each one checked against the NAV registry’s own records on Base Sepolia when you ask.</p>
      {desk ? <SettledHistory history={desk.history} /> : <Skeleton width="70%" />}
      <p className="bg-fold-link">{deployedAddress("callDesk") && <a className="grb-inline-tx" href={fundExplorer.address(deployedAddress("callDesk")!)} target="_blank" rel="noreferrer">View the desk on Base Sepolia<Icon name="external" size={12} /><span className="grb-sr-only"> (opens in a new tab)</span></a>}</p>
    </details></section>
  </div>;
}


/** The Calls tab of the options desk: the call desk while deployed, its honest state while not, and the pricing explainer either way. */
export function CoveredCallsTab({ deployed }: { deployed: boolean }) {
  const [terms, setTerms] = useState<CallDeskTerms>(CALL_DESK_TERMS);
  const [live, setLive] = useState<{ startNavMicros: bigint; strikeMicros: bigint } | null>(null);
  useEffect(() => {
    if (!deployed) return;
    let cancelled = false;
    readCallDesk(null).then(({ desk }) => {
      if (cancelled) return;
      setTerms(desk.terms);
      if (desk.current?.status === "live") setLive({ startNavMicros: desk.current.startNavMicros, strikeMicros: desk.current.strikeMicros });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [deployed]);
  return <>
    {deployed ? <CallDeskSection /> : <NotDeployedNotice what="The MAG7 covered call desk" />}
    <PricingExplainer terms={terms} live={live} />
    <DeskTerms terms={terms} />
  </>;
}

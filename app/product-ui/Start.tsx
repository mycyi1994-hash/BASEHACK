"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { formatUsdMicros } from "@/lib/nav-display";
import { shortTime } from "@/lib/product-market";
import { POSITIONING } from "@/lib/positioning";
import { NOT_DEPLOYED, NOT_DEPLOYED_MAINNET, isDeployed, isFundDeployed, mainnetDeployment } from "@/lib/deployment";
import { closedSessionText } from "@/lib/stocks/market-session";
import { FUND_DEPLOYMENT, FUND_WALLET_CHAIN, fundErrorMessage, fundRpc, quantity, readFundAccount, type FundAccount } from "@/lib/stocks/fund";
import { FAUCET_TERMS, formatTestEth } from "@/lib/faucet-terms";
import { isCallDeskDeployed } from "@/lib/calls/api";
import { isPutDeskDeployed } from "@/lib/puts/api";
import { frozenLabel } from "@/lib/stocks/dex-nav-gauge";
import { Icon } from "./Icons";
import { PageGuide } from "./ProductShell";
import { useWalletAccount } from "./WalletAccount";
import { switchToTestnet, useWalletChain } from "./WalletInvest";
import { useClientConfig } from "./ClientConfig";
import { useMarketSession } from "./NavDelay";
import { useDexNavGauge } from "./DexNavGauge";
import { useMarket } from "./MarketProvider";
import { useRecordCheck } from "./useRecordCheck";
import GasNotice from "./GasNotice";
import { UsageSinceLaunch } from "./Usage";

// The judge's quick start (/start): the product's loop in order, each step's state read from the real
// app now (the wallet, Base Sepolia, Base mainnet, the pins in lib/deployment.ts). A step is done only
// when the chain or the wallet says so; a step that cannot be done says why. Nothing is stored.

export type StepState = "done" | "todo" | "unavailable" | "checking";
const STATE_TEXT: Record<StepState, string> = { done: "Done", todo: "To do", unavailable: "Unavailable", checking: "Checking…" };

function Step({ n, title, state, children }: { n: number; title: string; state: StepState; children: ReactNode }) {
  return <li className={`grb-start-step is-${state}`} aria-labelledby={`start-step-${n}`}>
    <span className="grb-start-number" aria-hidden="true">{state === "done" ? <Icon name="check" size={16} /> : n}</span>
    <div className="grb-start-body">
      <header><h2 id={`start-step-${n}`}><span className="grb-sr-only">Step {n}: </span>{title}</h2><span className="grb-start-state">{STATE_TEXT[state]}</span></header>
      {children}
    </div>
  </li>;
}

/** A plain reason line under a step. */
const Why = ({ children }: { children: ReactNode }) => <p className="grb-start-why"><Icon name="info" size={15} /><span>{children}</span></p>;

/** The connected wallet's test ETH on Base Sepolia, read now; it needs no Basegate contract. */
function useGas(address: string | null) {
  const [read, setRead] = useState<{ owner: string; wei: bigint | null; error: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!address) return;
    let alive = true;
    fundRpc()("eth_getBalance", [address, "latest"])
      .then(value => { if (alive) setRead({ owner: address, wei: quantity(value), error: null }); })
      .catch(error => { if (alive) setRead({ owner: address, wei: null, error: error instanceof Error ? error.message : "Base Sepolia could not be read." }); });
    return () => { alive = false; };
  }, [address, attempt]);
  return { read: read?.owner === address ? read : null, reload: () => setAttempt(value => value + 1) };
}

/** The wallet's demo dollars and MAG7, once the fund's contracts are pinned. */
function useFundAccount(address: string | null) {
  const deployed = isFundDeployed() && isDeployed("pool");
  const [read, setRead] = useState<{ owner: string; account: FundAccount | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!address || !deployed) return;
    let alive = true;
    readFundAccount(address)
      .then(account => { if (alive) setRead({ owner: address, account, error: null }); })
      .catch(error => { if (alive) setRead({ owner: address, account: null, error: fundErrorMessage(error) }); });
    return () => { alive = false; };
  }, [address, deployed]);
  return { deployed, read: read?.owner === address ? read : null };
}

export function StartScreen() {
  const { address: shown, source, busy, connect, provider } = useWalletAccount();
  const address = source === "wallet" && shown ? shown : null;
  const chain = useWalletChain(provider, address ?? "");
  const onSepolia = chain === FUND_WALLET_CHAIN.chainId;
  const { eligibility, oneClick } = useClientConfig();
  const blocked = eligibility?.canTransact === false;
  const session = useMarketSession();
  const gauge = useDexNavGauge(null);
  const gas = useGas(address);
  const fund = useFundAccount(address);
  const { data, error } = useMarket();
  const { state: checkState } = useRecordCheck(data, error);
  const [switching, setSwitching] = useState<string | null>(null);

  // 1. What MAG7 is: the feeds now, from Base mainnet, and the NAV record once the registry is pinned.
  const feeds = gauge.gauge && gauge.gauge.state !== "unavailable" ? gauge.gauge : null;
  const step1: StepState = gauge.state === "loading" ? "checking" : feeds ? "done" : "unavailable";

  // 2. A wallet on Base Sepolia.
  const step2: StepState = !address ? "todo" : chain === null ? "checking" : onSepolia ? "done" : "todo";

  // 3. Test ETH (no contract needed) and demo dollars (the dUSD contract).
  const wei = gas.read?.wei ?? null;
  const dollars = fund.read?.account?.dollarsMicros ?? null;
  const shares = fund.read?.account?.sharesMicros ?? null;
  const step3: StepState = blocked ? "unavailable" : !address ? "todo" : wei === null && !gas.read?.error ? "checking"
    : !fund.deployed ? (wei !== null && wei >= FAUCET_TERMS.lowWei ? "unavailable" : "todo")
    : (wei !== null && wei >= FAUCET_TERMS.lowWei) && ((dollars ?? 0n) > 0n || (shares ?? 0n) > 0n) ? "done" : "todo";

  // 4. Invest: done once this wallet holds MAG7.
  const navReason = fund.read?.account && fund.read.account.nav.navMicros === null ? fund.read.account.nav.reason : null;
  const step4: StepState = blocked || !fund.deployed ? "unavailable" : !address ? "todo" : !fund.read ? "checking" : (shares ?? 0n) > 0n ? "done" : navReason ? "unavailable" : "todo";

  // 5. Portfolio and the NAV checked in this browser.
  const registry = isDeployed("registry");
  const step5: StepState = !registry ? "unavailable" : checkState === "loading" ? "checking" : checkState === "matched" && (shares ?? 0n) > 0n ? "done" : checkState === "failed" || checkState === "unavailable" ? "unavailable" : "todo";

  // 6. One programmable piece; it is never marked done here, since trying it is the reader's choice.
  const desk = isCallDeskDeployed();
  const putDesk = isPutDeskDeployed();
  const factory = mainnetDeployment().indexFactory;
  const closed = session && !session.open ? closedSessionText(session, shortTime) : null;

  async function switchChain() {
    if (!provider) return;
    setSwitching("Asking your wallet to switch…");
    try { await switchToTestnet(provider); setSwitching(null); } catch (reason) { setSwitching(reason instanceof Error ? reason.message : "Your wallet did not switch."); }
  }

  return <>
    <div className="grb-page-heading"><div><h1>Try Basegate in 3 minutes</h1><p>{POSITIONING.line} Six steps through it, each checked live against your wallet and the chain. {oneClick.enabled ? "Steps 1 to 5 use demo funds only; step 6 has one optional action with real funds, marked as such." : "Nothing here is real money."}</p></div></div>
    <PageGuide />
    <ol className="grb-start-steps">
      <Step n={1} title="See what MAG7 is, and why its price is checkable" state={step1}>
        <p>MAG7 is a demo basket token on Base Sepolia that tracks seven Coinbase tokenized stocks on Base, holding none of them: Apple, Microsoft, NVIDIA, Amazon, Meta, Tesla and Alphabet, in equal weight. Its NAV is computed from Coinbase’s Chainlink NAV feeds on Base, recorded on Base Sepolia with a fingerprint of the holdings, and recomputed in your browser, so you never have to trust our number.</p>
        {feeds ? <>
          <p className="grb-start-fact"><b>{feeds.state === "live" ? "Feeds live" : frozenLabel(feeds.frozenSince ?? feeds.feeds.blockTime, shortTime, feeds.feedsLive)}</b> · read from Base block {feeds.feeds.blockNumber.toLocaleString("en-US")} just now</p>
          <ul className="grb-start-feeds" aria-label="Coinbase NAV feeds now">{feeds.rows.map(row => <li key={row.symbol}><span>{row.symbol}</span><b>{formatUsdMicros(row.navMicros, 2)}</b></li>)}</ul>
        </> : gauge.state === "unavailable" && gauge.gauge?.state === "unavailable" ? <Why>The Coinbase NAV feeds could not be read from Base just now: {gauge.gauge.reason} <button type="button" className="grb-text-button" onClick={gauge.retry}>Try again</button></Why> : <p className="grb-caption" role="status">Reading the seven feeds from Base…</p>}
        {!registry && <Why>The MAG7 NAV record: {NOT_DEPLOYED}. The feeds above are what it will be priced from.</Why>}
        <div className="grb-start-actions"><Link prefetch={false} className="grb-inline-link" href="/methodology">How pricing works <Icon name="arrow" size={14} /></Link></div>
      </Step>

      <Step n={2} title="Connect a wallet on Base Sepolia" state={step2}>
        <p>Use Base Account (Coinbase’s smart wallet, no extension needed) or a browser wallet. Basegate settles on Base Sepolia, a test network.</p>
        {!address ? <div className="grb-start-actions"><button type="button" className="grb-button" disabled={busy} onClick={() => void connect()}><Icon name="wallet" size={17} />{busy ? "Connecting…" : "Connect wallet"}</button></div>
          : onSepolia ? <p className="grb-start-fact"><b>Connected</b> <code>{address.slice(0, 6)}…{address.slice(-4)}</code> on {FUND_DEPLOYMENT.name}</p>
          : chain !== null && <div className="grb-start-actions"><button type="button" className="grb-button" onClick={() => void switchChain()}>Switch to Base Sepolia</button>{switching && <span role="status" className="grb-caption">{switching}</span>}</div>}
      </Step>

      <Step n={3} title="Get test ETH and demo dollars" state={step3}>
        <p>Test ETH pays network fees; demo dollars (dUSD) are what you invest. Neither has any value.</p>
        {blocked ? <Why>{eligibility?.message}</Why> : !address ? <Why>Connect a wallet first.</Why> : <>
          {gas.read?.error ? <Why>Your test ETH could not be read: {gas.read.error}</Why>
            : wei !== null && <p className="grb-start-fact"><b>{formatTestEth(wei)}</b> in this wallet on {FUND_DEPLOYMENT.name}</p>}
          {wei !== null && <GasNotice address={address} gasWei={wei} onFunded={gas.reload} />}
          {!fund.deployed ? <Why>Demo dollars: {NOT_DEPLOYED}.</Why>
            : fund.read?.error ? <Why>{fund.read.error}</Why>
            : dollars !== null && <p className="grb-start-fact"><b>{formatUsdMicros(dollars, 2)}</b> demo dollars. {dollars === 0n && <Link prefetch={false} className="grb-inline-link" href="/products/mag7#investment">Claim 10,000 dUSD on the MAG7 page <Icon name="arrow" size={14} /></Link>}</p>}
        </>}
      </Step>

      <Step n={4} title="Invest in MAG7" state={step4}>
        <p>Buy MAG7 with demo dollars. The order goes to the fund at the NAV or to a pool, whichever pays you more.</p>
        {blocked ? <Why>{eligibility?.message}</Why>
          : !fund.deployed ? <Why>The MAG7 fund: {NOT_DEPLOYED}.</Why>
          : navReason ? <Why>{navReason}{closed ? ` ${closed}` : ""}</Why>
          : shares !== null && shares > 0n ? <p className="grb-start-fact"><b>You hold MAG7.</b></p> : null}
        {!fund.deployed && closed && <Why>{closed}</Why>}
        <div className="grb-start-actions"><Link prefetch={false} className="grb-inline-link" href="/products/mag7#investment">Open the order panel <Icon name="arrow" size={14} /></Link></div>
      </Step>

      <Step n={5} title="See it in Portfolio, and verify the NAV" state={step5}>
        <p>Portfolio shows what your wallet holds. Transparency reads the latest record straight from Base Sepolia and recomputes it from the feeds in your browser.</p>
        {!registry ? <Why>The NAV registry: {NOT_DEPLOYED}, so there is no record to verify yet.</Why>
          : checkState === "matched" ? <p className="grb-start-fact"><b>The latest NAV record matched</b> when recomputed in this browser.</p>
          : checkState === "failed" ? <Why>The latest record did not match when recomputed here. Transparency shows which check failed.</Why> : null}
        <div className="grb-start-actions"><Link prefetch={false} className="grb-inline-link" href="/portfolio">Portfolio <Icon name="arrow" size={14} /></Link><Link prefetch={false} className="grb-inline-link" href="/products/mag7/transparency">Transparency <Icon name="arrow" size={14} /></Link></div>
      </Step>

      <Step n={6} title="Try one programmable piece" state="todo">
        <ul className="grb-start-options">
          <li><b>Build an index</b><span>Pick up to ten Coinbase tokenized stocks and weights; the preview prices it live from the feeds.{factory ? "" : ` Creating it on chain waits for the factory: ${NOT_DEPLOYED_MAINNET.replace(/^N/, "n")}.`}</span><Link prefetch={false} className="grb-inline-link" href="/indexes">Indexes <Icon name="arrow" size={14} /></Link></li>
          <li><b>Write or buy an option</b><span>{desk || putDesk ? "Deposit MAG7 for a covered call’s premium or demo dollars for a cash-secured put’s, or buy either, priced on chain with Black–Scholes." : `The options desk: ${NOT_DEPLOYED}. The page still prices a call and a put from a NAV you type.`}{(desk || putDesk) && !(desk && putDesk) ? ` The ${desk ? "put" : "call"} desk: ${NOT_DEPLOYED}.` : ""}</span><Link prefetch={false} className="grb-inline-link" href="/options">Options <Icon name="arrow" size={14} /></Link></li>
          <li><b>Buy the seven stocks directly</b><span>{oneClick.enabled ? "Real funds, optional: buy the real Coinbase tokenized stocks on Base mainnet in MAG7’s weights with your own USDC, within small limits per order and per day." : "A live quote for buying the real Coinbase tokenized stocks on Base in MAG7’s weights with USDC. One-click buying is not enabled, so it is a read-only preview."}</span><Link prefetch={false} className="grb-inline-link" href="/products/mag7#one-click">One-click basket <Icon name="arrow" size={14} /></Link></li>
          <li><b>See the weekend rule</b><span>{session ? session.open ? `The US session is open now${session.closesAt ? ` until ${shortTime(session.closesAt)}` : ""}. ` : `${closedSessionText(session, shortTime)} ` : ""}When it is closed, the v4 pools keep trading on the last NAV: a trade away from it pays 1%, rising to 5% over 24 hours, and a trade back toward it pays 0.30%.</span><Link prefetch={false} className="grb-inline-link" href="/pools">Pools <Icon name="arrow" size={14} /></Link><Link prefetch={false} className="grb-inline-link" href="/weekend">One recorded weekend, stop by stop <Icon name="arrow" size={14} /></Link></li>
        </ul>
      </Step>
    </ol>
    <UsageSinceLaunch />
  </>;
}

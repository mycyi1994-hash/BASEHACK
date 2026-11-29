"use client";

import { useEffect, useRef, useState, type Ref } from "react";
import { FUND_WALLET_CHAIN, POOL_ORDER_SECONDS, fundErrorMessage, readChainTime, simulateFundCall, waitForFundReceipt, type FundReceipt, type TransactionCall } from "@/lib/stocks/fund";
import { Icon } from "./Icons";
import { useWalletAccount } from "./WalletAccount";
import { TxLink, sendFromWallet, switchToTestnet, type Provider } from "./WalletInvest";
import { RegionNotice, TransactGate } from "./Eligibility";
import { useTransactState } from "./ClientConfig";
import { sendCallsOnTestnet, usesSendCalls } from "./WalletBatch";

// What the liquidity panels on Pools share: the wallet gate, the plan of transactions a deposit or a
// withdrawal takes, and the steps list that follows it.

export type StepState = "idle" | "wallet" | "chain" | "done" | "skipped";
export type TxStep<K extends string> = { key: K; label: string; state: StepState; hash?: string };
/**
 * One transaction of a plan: the call (null when it turns out not to be needed), worked out when its
 * turn comes, with the plan's progress so far; and what to read from its receipt.
 */
export type PlanStep<K extends string> = { key: K; label: string; approval: boolean; request: (progress: PlanProgress) => Promise<TransactionCall | null>; read?: (receipt: FundReceipt) => void };
/** How far a plan got: the newest block it saw, the transactions that went through, the last one sent and the step it was on. */
export type PlanProgress = { block: number; hashes: string[]; lastHash: string | null; step?: string };

const STEP_STATE: Record<StepState, string> = { idle: "Next", wallet: "Confirm in your wallet", chain: "Confirming on Base Sepolia…", done: "Done", skipped: "Not needed" };

/** A pool order's deadline: ten minutes from the chain's clock or this device's, whichever is later. */
export async function orderDeadline() {
  return Math.max(Math.floor(Date.now() / 1000), await readChainTime().catch(() => 0)) + POOL_ORDER_SECONDS;
}

/**
 * Sends a plan's transactions from the wallet. Each call other than an approval is dry-run first, so
 * a revert shows its reason before the wallet opens. Where the wallet batches (EIP-5792), the
 * approvals just before an action go with it as one confirmation: an approval's request needs nothing
 * from an earlier receipt, so it is worked out the same way, and the batch is simulated in order.
 * `progress` keeps the newest block and the hashes even when a step fails. Once `signal` aborts (the
 * panel has gone), the wallet is not asked for another step.
 */
export async function runPlan<K extends string>(plan: PlanStep<K>[], options: { provider: Provider; from: string; progress: PlanProgress; mark: (key: K, state: StepState, hash?: string) => void; signal?: AbortSignal; batched?: boolean }) {
  const { provider, from, progress, mark, signal } = options;
  const batched = options.batched ?? await usesSendCalls(provider, from, true).catch(() => false);
  let pending: { step: PlanStep<K>; request: TransactionCall }[] = [];
  for (const step of plan) {
    signal?.throwIfAborted();
    progress.step = step.key;
    const request = await step.request(progress);
    if (!request) { mark(step.key, "skipped"); continue; }
    if (batched && step.approval) { pending.push({ step, request }); continue; }
    if (batched && pending.length) {
      const group = [...pending, { step, request }];
      pending = [];
      for (const entry of group) mark(entry.step.key, "wallet");
      const sent = await sendCallsOnTestnet(provider, from, group.map(entry => entry.request), { minBlock: progress.block });
      const hash = sent.transactionHashes[sent.transactionHashes.length - 1];
      progress.lastHash = hash;
      for (const entry of group) mark(entry.step.key, "chain", hash);
      const receipt = await waitForFundReceipt(hash);
      if (receipt.status !== "success") throw new Error("The transaction did not go through on Base Sepolia.");
      progress.block = Math.max(progress.block, receipt.block);
      progress.hashes.push(...sent.transactionHashes);
      step.read?.(receipt);
      for (const entry of group) mark(entry.step.key, "done");
      continue;
    }
    await sendOne(step, request);
  }
  // Approvals left at the end of a plan (none today) go one by one.
  for (const entry of pending) await sendOne(entry.step, entry.request);

  async function sendOne(step: PlanStep<K>, request: TransactionCall) {
    if (!step.approval) await simulateFundCall(from, request, { minBlock: progress.block });
    signal?.throwIfAborted();
    mark(step.key, "wallet");
    const hash = await sendFromWallet(provider, from, request);
    progress.lastHash = hash;
    mark(step.key, "chain", hash);
    const receipt = await waitForFundReceipt(hash);
    if (receipt.status !== "success") throw new Error(step.approval ? "The approval failed on Base Sepolia." : "The transaction did not go through on Base Sepolia.");
    progress.block = Math.max(progress.block, receipt.block);
    progress.hashes.push(hash);
    step.read?.(receipt);
    mark(step.key, "done");
  }
}

/** A signal that aborts when the panel unmounts, for `runPlan`: a plan stops at the next step once its page has gone. */
export function useUnmountSignal() {
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    return () => current.abort();
  }, []);
  return () => controller.current?.signal;
}

export function TxSteps<K extends string>({ steps, listRef }: { steps: TxStep<K>[]; listRef?: Ref<HTMLOListElement> }) {
  return <><ol ref={listRef} tabIndex={-1} className="grb-tx-steps" aria-live="polite">{steps.map((step, index) => <li key={step.key} className={`is-${step.state === "skipped" ? "done" : step.state}`}>
    <span aria-hidden="true">{step.state === "done" || step.state === "skipped" ? <Icon name="check" size={14} /> : index + 1}</span>
    <div><b>{step.label}</b><small>{STEP_STATE[step.state]}</small>{step.hash && <TxLink hash={step.hash}>View transaction</TxLink>}</div>
  </li>)}</ol><p className="grb-caption">Keep this page open. Each step takes a few seconds on Base Sepolia.</p></>;
}

/** What a panel shows until the wallet is installed, connected and on Base Sepolia; null once it is. */
export function WalletGate({ provider, chain }: { provider: Provider | null; chain: string | null; purpose?: string }) {
  const { address, source, busy, message, connect } = useWalletAccount();
  const [switching, setSwitching] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const connected = source === "wallet" && Boolean(address);
  const transact = useTransactState(address);
  if (transact === "blocked") return <RegionNotice />;
  if (!connected || !provider) return <div className="grb-wallet-gate">
    <p>Connect wallet to provide liquidity with MAG7 and demo dollars, which have no value, and receive a share of the pool’s fees.</p>
    <button type="button" className="grb-button" disabled={busy} onClick={() => void connect()}><Icon name="wallet" size={17} />{busy ? "Connecting…" : "Connect wallet"}</button>
    {message && <p className="grb-caption" role="status">{message}</p>}
  </div>;
  if (chain !== FUND_WALLET_CHAIN.chainId) return <div className="grb-wallet-gate">
    <p>{chain ? "Your wallet is on another network. The pool is on Base Sepolia." : "Checking your wallet’s network…"}</p>
    <button type="button" className="grb-button" disabled={switching || !chain} onClick={() => {
      setSwitching(true); setFailure(null);
      switchToTestnet(provider).catch(error => setFailure(fundErrorMessage(error))).finally(() => setSwitching(false));
    }}>{switching ? "Switching…" : "Switch to Base Sepolia"}</button>
    {failure && <p className="grb-inline-error" role="alert">{failure}</p>}
  </div>;
  if (transact !== "ready") return <TransactGate address={address} />;
  return null;
}

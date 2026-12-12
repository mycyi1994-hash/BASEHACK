"use client";

import { useEffect, useState } from "react";
import { FUND_WALLET_CHAIN, FUND_DEPLOYMENT, fundRpc, hexBlock, readBlock, waitForFundReceipt, type TransactionCall } from "@/lib/stocks/fund";
import { GEOBLOCK_MESSAGE } from "@/lib/geoblock";
import { appendsOwnAttribution, canBatch, paymasterRefused, readWalletCapabilities, sendBatch, simulateCalls, walletCancelled, type WalletCapabilities } from "@/lib/wallet/batch";
import type { Eip1193Provider } from "@/lib/wallet/providers";
import { approveThenAct as approveThenActWith, type ApproveThenActInput } from "@/lib/wallet/approve-then-act";
import { currentBuilderSuffix, currentPaymasterOffered, currentPaymasterUrl, useClientConfig, walletMayTransact } from "./ClientConfig";

// One wallet confirmation for an approval and the action it allows (EIP-5792, lib/wallet/batch.ts),
// for every wallet flow on Base Sepolia: invest and the pools, lending, the call and put desks and
// the liquidity plans. A wallet without wallet_sendCalls keeps the sequential path.

type Provider = Eip1193Provider;

const cache = new WeakMap<object, Map<string, Promise<WalletCapabilities>>>();
/** The wallet's EIP-5792 capabilities on `chainId` for `address`, read once per wallet, account and chain. */
export function walletCapabilities(provider: Provider, address: string, chainId: number = FUND_DEPLOYMENT.chainId): Promise<WalletCapabilities> {
  let byKey = cache.get(provider);
  if (!byKey) { byKey = new Map(); cache.set(provider, byKey); }
  const key = `${address.toLowerCase()}:${chainId}`;
  let read = byKey.get(key);
  if (!read) { read = readWalletCapabilities(provider, address, chainId); byKey.set(key, read); }
  return read;
}

/** Whether this wallet sends a batch as one confirmation on `chainId`; null while it is asked. */
export function useWalletBatching(provider: Provider | null, address: string, chainId: number = FUND_DEPLOYMENT.chainId): boolean | null {
  const [state, setState] = useState<{ key: string; batches: boolean } | null>(null);
  const key = provider && address ? `${address.toLowerCase()}:${chainId}` : null;
  useEffect(() => {
    if (!provider || !key) return;
    let alive = true;
    walletCapabilities(provider, address, chainId).then(capabilities => { if (alive) setState({ key, batches: canBatch(capabilities) }); });
    return () => { alive = false; };
  }, [provider, address, chainId, key]);
  return state?.key === key ? state.batches : null;
}

function gate(from: string) {
  const allowed = walletMayTransact(from);
  if (allowed === "blocked") throw new Error(GEOBLOCK_MESSAGE);
  if (allowed !== "ready") throw new Error("Confirm that you are not a U.S. person and not in the United States, then try again.");
}

export type BatchResult = { transactionHashes: string[]; sponsored: boolean };

/**
 * Sends `calls` from the connected wallet on Base Sepolia as one EIP-5792 batch, after the same gates
 * as sendFromWallet (the chain, read again; the geoblock; the attestation) and a simulation of the
 * whole batch in order. Gas is sponsored when the paymaster is configured and the wallet supports it;
 * a paymaster refusal sends the batch again with the wallet paying, and says so.
 */
export async function sendCallsOnTestnet(provider: Provider, from: string, calls: readonly TransactionCall[], options: { minBlock?: number } = {}): Promise<BatchResult> {
  const chain = String(await provider.request({ method: "eth_chainId" })).toLowerCase();
  if (chain !== FUND_WALLET_CHAIN.chainId) throw new Error("Switch your wallet to Base Sepolia, then try again.");
  gate(from);
  const capabilities = await walletCapabilities(provider, from);
  if (calls.length > 1 ? !canBatch(capabilities) : !capabilities.paymasterService) throw new Error("This wallet sends one transaction at a time.");
  const rpc = fundRpc();
  await simulateCalls(rpc, from, calls, hexBlock(await readBlock(rpc, options.minBlock)));
  const paymasterUrl = capabilities.paymasterService ? await currentPaymasterUrl(from) : null;
  const base = { from, chainId: FUND_DEPLOYMENT.chainId, calls, dataSuffix: currentBuilderSuffix(), capabilities, sdkAttribution: appendsOwnAttribution(provider) };
  try {
    const sent = await sendBatch(provider, { ...base, paymasterUrl });
    return { transactionHashes: sent.transactionHashes, sponsored: Boolean(paymasterUrl) };
  } catch (error) {
    if (!paymasterUrl || walletCancelled(error) || !paymasterRefused(error)) throw error;
    const sent = await sendBatch(provider, { ...base, paymasterUrl: null });
    return { transactionHashes: sent.transactionHashes, sponsored: false };
  }
}

/**
 * Whether a panel's approval and action go to the wallet as one wallet_sendCalls: with an approval,
 * when the wallet batches; with none, only when the gas can be sponsored (the paymaster is offered
 * and the wallet supports it), since a single call otherwise gains nothing.
 */
export async function usesSendCalls(provider: Provider, from: string, hasApproval: boolean): Promise<boolean> {
  const capabilities = await walletCapabilities(provider, from);
  return hasApproval ? canBatch(capabilities) : capabilities.paymasterService && currentPaymasterOffered();
}

/** An approval and its action (lib/wallet/approve-then-act.ts) with this page's batch sender and receipts. */
export const approveThenAct = (input: Omit<ApproveThenActInput, "sendCalls" | "waitReceipt">) =>
  approveThenActWith({ ...input, sendCalls: (provider, from, calls, options) => sendCallsOnTestnet(provider, from, calls, options), waitReceipt: hash => waitForFundReceipt(hash) });

/** "Approve demo dollars" + "Invest in MAG7" → "Approve demo dollars and invest in MAG7". */
export const batchedLabel = (approval: string, action: string) => `${approval} and ${action.charAt(0).toLowerCase()}${action.slice(1)}`;

/**
 * Who pays this wallet's gas on Base Sepolia: "sponsored" when the Worker offers the paymaster and
 * the wallet supports the paymasterService capability, "wallet" otherwise; null while it is asked.
 */
export function useGasPayer(provider: Provider | null, address: string): "sponsored" | "wallet" | null {
  const { paymaster } = useClientConfig();
  const [state, setState] = useState<{ key: string; sponsored: boolean } | null>(null);
  const key = provider && address ? `${address.toLowerCase()}:${paymaster}` : null;
  useEffect(() => {
    if (!provider || !key) return;
    let alive = true;
    walletCapabilities(provider, address).then(capabilities => { if (alive) setState({ key, sponsored: paymaster && capabilities.paymasterService }); });
    return () => { alive = false; };
  }, [provider, address, key, paymaster]);
  return state?.key === key ? (state.sponsored ? "sponsored" : "wallet") : null;
}

/** The review line for the network fee. */
export const gasText = (payer: "sponsored" | "wallet" | null) => payer === "sponsored" ? "Base Sepolia, gas sponsored by Basegate (no test ETH needed)" : "Base Sepolia, gas paid by your wallet in test ETH";

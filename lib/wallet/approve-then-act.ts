/**
 * An approval and the action it allows, from the visitor's wallet: as one EIP-5792 batch when the
 * wallet batches (lib/wallet/batch.ts), or one after the other. The action is dry-run first either
 * way (in a batch, after the approval, by eth_simulateV1). With a batch, only the action's step moves,
 * since the panel shows one step for both. The page supplies how to send and how to wait for receipts.
 */
import type { FundReceipt, TransactionCall } from "../stocks/fund";
import type { Eip1193Provider as Provider } from "./providers";
export type StepMark = (state: "idle" | "wallet" | "chain" | "done", hash?: string) => void;

export type ApproveThenActInput = {
  provider: Provider; from: string; approval: TransactionCall | null; action: TransactionCall;
  /** Send through wallet_sendCalls (the approval, when there is one, and the action together). */
  batched: boolean; minBlock: number;
  markApproval: StepMark; markAction: StepMark;
  /** One call through the sequential path (sendFromWallet), returning its hash. */
  sendOne: (provider: Provider, from: string, call: TransactionCall) => Promise<string>;
  /** The batch through wallet_sendCalls, simulated and gated by the sender, returning its transaction hashes. */
  sendCalls: (provider: Provider, from: string, calls: TransactionCall[], options: { minBlock: number }) => Promise<{ transactionHashes: string[]; sponsored: boolean }>;
  simulateAction: (from: string, call: TransactionCall, options: { minBlock: number }) => Promise<unknown>;
  waitReceipt: (hash: string) => Promise<FundReceipt>;
  approvalFailed: string;
};

export async function approveThenAct(input: ApproveThenActInput): Promise<{ receipt: FundReceipt; hash: string; sponsored: boolean; batched: boolean }> {
  const { provider, from, approval, action, batched, markApproval, markAction, sendOne, sendCalls, simulateAction, waitReceipt } = input;
  let block = input.minBlock;
  if (batched) {
    markAction("wallet");
    const sent = await sendCalls(provider, from, approval ? [approval, action] : [action], { minBlock: block });
    const hash = sent.transactionHashes[sent.transactionHashes.length - 1];
    if (!hash) throw new Error("The wallet confirmed the batch without a transaction.");
    markAction("chain", hash);
    return { receipt: await waitReceipt(hash), hash, sponsored: sent.sponsored, batched: true };
  }
  if (approval) {
    markApproval("wallet");
    const hash = await sendOne(provider, from, approval);
    markApproval("chain", hash);
    const receipt = await waitReceipt(hash);
    if (receipt.status !== "success") throw new Error(input.approvalFailed);
    block = Math.max(block, receipt.block);
    markApproval("done");
  }
  await simulateAction(from, action, { minBlock: block });
  markAction("wallet");
  const hash = await sendOne(provider, from, action);
  markAction("chain", hash);
  return { receipt: await waitReceipt(hash), hash, sponsored: false, batched: false };
}

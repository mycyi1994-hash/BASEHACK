/**
 * Sending a prepared one-click order from the visitor's wallet on Base mainnet: one EIP-5792 batch
 * (the exact USDC approval and every swap, atomically) where the wallet can, or one transaction after
 * another otherwise. Enabled by the owner's decision of 29 Nov 2026 (`ONE_CLICK_BUY_ENABLED` is "true"
 * in vite.config.ts); with the var at anything else every path here refuses first. Every path starts
 * by refusing unless the order is enabled, the visitor may transact (the same US geoblock and
 * attestation refusal as sendFromWallet and sendFromWalletOnBase, checked here too because the batch
 * does not go through them), the order is for exactly the total the visitor reviewed, the calls are
 * exactly the ones rebuilt here from the server's quote, and a simulation of all of them from the
 * wallet (eth_simulateV1 on Base) succeeds. Untested with a real wallet and real USDC until the
 * owner's own first small order: only mocked providers and the recorded simulation so far.
 */
import { canBatch, sendBatch, simulateCalls, type WalletCapabilities } from "../wallet/batch";
import type { Eip1193Provider } from "../wallet/providers";
import type { TransactState } from "../attestation";
import { GEOBLOCK_MESSAGE } from "../geoblock";
import { approvalMicros } from "./panel";
import { buyCalls, ONE_CLICK_DISABLED, type QuotedLeg, type TransactionCall } from "./route";

export const BASE_CHAIN_ID = 8453;

export type SendOrderInput = {
  enabled: boolean;
  provider: Pick<Eip1193Provider, "request">;
  from: string;
  /** The page's geoblock and attestation state for `from` (walletMayTransact); anything but "ready" refuses. */
  mayTransact: (from: string) => TransactState;
  /** The order's total in USDC base units as the visitor reviewed it: the approval must be for exactly this. */
  totalMicros: bigint;
  /** The server's legs (minimums included) and deadline; the calls are rebuilt from them and compared. */
  legs: readonly QuotedLeg[];
  deadline: bigint;
  serverCalls: readonly TransactionCall[];
  capabilities: WalletCapabilities;
  dataSuffix: `0x${string}` | null;
  sdkAttribution: boolean;
  rpc: (method: string, params: unknown[]) => Promise<unknown>;
  /** One call through sendFromWalletOnBase (chain switch and check, gates, Builder Code suffix). */
  sendOne: (call: TransactionCall) => Promise<string>;
  waitReceipt: (hash: string) => Promise<{ status: "success" | "reverted"; block: number }>;
  onStep?: (step: { index: number; count: number; state: "wallet" | "chain" | "done"; hash?: string }) => void;
};

const same = (a: readonly TransactionCall[], b: readonly TransactionCall[]) => a.length === b.length && a.every((call, index) => call.to.toLowerCase() === b[index].to.toLowerCase() && call.data.toLowerCase() === b[index].data.toLowerCase());

export async function sendBasketOrder(input: SendOrderInput): Promise<{ transactionHashes: string[]; batched: boolean }> {
  if (!input.enabled) throw new Error(`${ONE_CLICK_DISABLED}.`);
  const allowed = input.mayTransact(input.from);
  if (allowed === "blocked") throw new Error(GEOBLOCK_MESSAGE);
  if (allowed !== "ready") throw new Error("Confirm that you are not a U.S. person and not in the United States, then try again.");
  // The approval is the legs' total (buyCalls): it must be the amount on the review, to the base unit.
  if (approvalMicros(input.legs) !== input.totalMicros) throw new Error("The prepared order is not for the amount you reviewed. Nothing was sent.");
  const calls = buyCalls(input.from, input.legs, input.deadline);
  if (!same(calls, input.serverCalls)) throw new Error("The prepared order does not match its quote. Nothing was sent.");
  await simulateCalls(input.rpc, input.from, calls, "latest");
  if (canBatch(input.capabilities)) {
    input.onStep?.({ index: 0, count: 1, state: "wallet" });
    const sent = await sendBatch(input.provider, { from: input.from, chainId: BASE_CHAIN_ID, calls, dataSuffix: input.dataSuffix, capabilities: input.capabilities, sdkAttribution: input.sdkAttribution });
    input.onStep?.({ index: 0, count: 1, state: "done", hash: sent.transactionHashes[sent.transactionHashes.length - 1] });
    return { transactionHashes: sent.transactionHashes, batched: true };
  }
  const hashes: string[] = [];
  for (const [index, call] of calls.entries()) {
    input.onStep?.({ index, count: calls.length, state: "wallet" });
    const hash = await input.sendOne(call);
    input.onStep?.({ index, count: calls.length, state: "chain", hash });
    const receipt = await input.waitReceipt(hash);
    if (receipt.status !== "success") throw new Error(index === 0 ? "The USDC approval failed on Base." : "A swap was reverted on Base; the stocks bought before it stay in your wallet.");
    hashes.push(hash);
    input.onStep?.({ index, count: calls.length, state: "done", hash });
    // Each swap is dry-run again after the one before it, so a moved price stops the rest before the wallet opens.
    if (index + 1 < calls.length) await simulateCalls(input.rpc, input.from, calls.slice(index + 1), "latest");
  }
  return { transactionHashes: hashes, batched: false };
}

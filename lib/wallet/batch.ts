/**
 * EIP-5792 batching: one wallet confirmation for an approval and the action it allows, where the
 * wallet can do it, and the sequential path everywhere else.
 *
 * What the wallet is asked (EIP-5792 v2.0.0, https://eips.ethereum.org/EIPS/eip-5792, and the
 * Coinbase Wallet SDK reference for `@base-org/account`, docs.cdp.coinbase.com/coinbase-wallet/
 * reference/core/provider-rpc-methods/wallet_sendCalls, read 28 Nov 2026):
 *
 * - `wallet_getCapabilities [address, [chainId]]` answers an object keyed by hex chain id, each with
 *   `atomic: { status: "supported" | "ready" | "unsupported" }` (EIP-5792 v2; the Coinbase reference
 *   calls the field `supported`, so both are read), `paymasterService: { supported }` (ERC-7677) and
 *   `dataSuffix: { supported }` (ERC-8021). A wallet without the method has no batching.
 * - `wallet_sendCalls [{ version: "2.0.0", from, chainId, atomicRequired, calls: [{ to, data, value }],
 *   capabilities }]` answers `{ id }` (v2), a bare id (v1 wallets) or `{ batchId }` (the Coinbase
 *   reference's example).
 * - `wallet_getCallsStatus [id]` answers `status` 100 (pending), 200 (confirmed), 400 (failed
 *   offchain), 500 (reverted) or 600 (partly reverted), with `receipts`; v1 wallets answer
 *   "PENDING" / "CONFIRMED".
 *
 * The Builder Code (lib/builder-code.ts) in a batch: the ERC-8021 `dataSuffix` capability,
 * `{ value, optional: true }`, which the wallet appends to the calldata it submits (for a smart account,
 * `userOp.callData`) — docs.base.org "Builder Codes for app developers" and the Coinbase reference's
 * dataSuffix page; viem 2.57's `sendCalls` sends the same shape. Base Account already appends the
 * suffix from the SDK's `preference.attribution.dataSuffix` ("appended to the initCode and executeBatch
 * calldata", @base-org/account 2.6.0 core/provider/interface.d.ts), so it is not sent a second one.
 * A wallet that says it does not support the capability gets the suffix on each call's own calldata
 * instead, which the contracts ignore (onchain/test/BuilderCodeSuffix.test.ts).
 */
import { withDataSuffix } from "../builder-code";
import type { TransactionCall } from "../stocks/fund";
import { isSmartWallet, type Eip1193Provider } from "./providers";

export type AtomicStatus = "supported" | "ready" | "unsupported";
export type WalletCapabilities = {
  /** Null when the wallet does not answer wallet_getCapabilities at all. */
  atomic: AtomicStatus | null;
  paymasterService: boolean;
  dataSuffix: boolean | null;
};

export const NO_CAPABILITIES: WalletCapabilities = Object.freeze({ atomic: null, paymasterService: false, dataSuffix: null });

const chainHex = (chainId: number) => `0x${chainId.toString(16)}`;

/** The capabilities for one chain from a wallet_getCapabilities answer (keys may be hex or decimal; "0x0" applies to every chain). */
export function capabilitiesFor(answer: unknown, chainId: number): WalletCapabilities {
  if (!answer || typeof answer !== "object") return NO_CAPABILITIES;
  const byChain = answer as Record<string, unknown>;
  const pick = (key: string) => (byChain[key] && typeof byChain[key] === "object" ? byChain[key] as Record<string, unknown> : {});
  const merged: Record<string, unknown> = { ...pick("0x0"), ...pick(String(chainId)), ...pick(chainHex(chainId)) };
  const record = (value: unknown) => (value && typeof value === "object" ? value as Record<string, unknown> : null);
  const atomic = record(merged.atomic);
  const legacy = record(merged.atomicBatch);
  const status = atomic ? (atomic.status ?? atomic.supported) : legacy?.supported === true ? "supported" : null;
  const flag = (value: unknown) => record(value)?.supported === true;
  return {
    atomic: status === "supported" || status === "ready" || status === "unsupported" ? status : status === true ? "supported" : "unsupported",
    paymasterService: flag(merged.paymasterService),
    dataSuffix: merged.dataSuffix === undefined ? null : flag(merged.dataSuffix),
  };
}

/** Whether the wallet can run a batch as one confirmation, atomically: "supported", or "ready" (it upgrades the account first, EIP-7702). */
export const canBatch = (capabilities: WalletCapabilities) => capabilities.atomic === "supported" || capabilities.atomic === "ready";

/** What the wallet says it can do on `chainId` for `address`; NO_CAPABILITIES when it does not implement EIP-5792 or refuses. */
export async function readWalletCapabilities(provider: Pick<Eip1193Provider, "request">, address: string, chainId: number): Promise<WalletCapabilities> {
  try {
    const answer = await provider.request({ method: "wallet_getCapabilities", params: [address, [chainHex(chainId)]] });
    return capabilitiesFor(answer, chainId);
  } catch {
    // Some wallets reject the chain filter; ask once more without it.
    try { return capabilitiesFor(await provider.request({ method: "wallet_getCapabilities", params: [address] }), chainId); } catch { return NO_CAPABILITIES; }
  }
}

export type SendCallsOptions = {
  from: string;
  chainId: number;
  calls: readonly TransactionCall[];
  /** The ERC-8021 Builder Code suffix, or null for none. */
  dataSuffix: `0x${string}` | null;
  capabilities: WalletCapabilities;
  /** Base Account and other SDK smart wallets that already append the SDK's attribution suffix. */
  sdkAttribution: boolean;
  /** An ERC-7677 paymaster URL (our proxy) to sponsor the gas; only sent when the wallet supports it. */
  paymasterUrl?: string | null;
};

export type SendCallsParams = {
  version: "2.0.0";
  from: string;
  chainId: string;
  atomicRequired: true;
  calls: { to: string; data: string; value: "0x0" }[];
  capabilities?: Record<string, unknown>;
};

/**
 * The wallet_sendCalls parameters: every call with no value, atomic, the Builder Code as the
 * `dataSuffix` capability (optional, so a wallet without it still sends), and the paymaster when the
 * wallet supports it. The calls are passed exactly as built: an approval is for its exact amount.
 */
export function sendCallsParams(options: SendCallsOptions): SendCallsParams {
  const { from, chainId, calls, dataSuffix, capabilities, sdkAttribution, paymasterUrl } = options;
  if (!calls.length) throw new Error("Nothing to send.");
  const perCall = Boolean(dataSuffix) && !sdkAttribution && capabilities.dataSuffix === false;
  const extra: Record<string, unknown> = {};
  if (dataSuffix && !sdkAttribution && !perCall) extra.dataSuffix = { value: dataSuffix, optional: true };
  if (paymasterUrl && capabilities.paymasterService) extra.paymasterService = { url: paymasterUrl, optional: true };
  return {
    version: "2.0.0",
    from,
    chainId: chainHex(chainId),
    atomicRequired: true,
    calls: calls.map(call => ({ to: call.to, data: perCall ? withDataSuffix(call.data, dataSuffix) : call.data, value: "0x0" })),
    ...(Object.keys(extra).length ? { capabilities: extra } : {}),
  };
}

/** The batch id from a wallet_sendCalls answer: `{ id }`, a bare string, or `{ batchId }`. */
export function callsId(answer: unknown): string {
  const value = typeof answer === "string" ? answer : (answer as { id?: unknown; batchId?: unknown } | null)?.id ?? (answer as { batchId?: unknown } | null)?.batchId;
  if (typeof value !== "string" || !value) throw new Error("The wallet did not return the batch it sent.");
  return value;
}

export type CallsStatus = { state: "pending" | "confirmed" | "failed" | "reverted" | "partial"; transactionHashes: string[]; atomic: boolean | null };

/** A wallet_getCallsStatus answer, v2 numeric or v1 string. */
export function parseCallsStatus(answer: unknown): CallsStatus {
  const record = (answer ?? {}) as { status?: unknown; receipts?: unknown; atomic?: unknown };
  const receipts = Array.isArray(record.receipts) ? record.receipts as { transactionHash?: unknown; status?: unknown }[] : [];
  const hashes = [...new Set(receipts.map(receipt => receipt?.transactionHash).filter((hash): hash is string => typeof hash === "string" && /^0x[0-9a-f]{64}$/i.test(hash)).map(hash => hash.toLowerCase()))];
  const code = typeof record.status === "number" ? record.status : typeof record.status === "string" && /^\d+$/.test(record.status) ? Number(record.status) : null;
  const text = typeof record.status === "string" ? record.status.toUpperCase() : "";
  const anyFailed = receipts.some(receipt => receipt?.status === "0x0");
  let state: CallsStatus["state"];
  if (code !== null) state = code < 200 ? "pending" : code < 300 ? "confirmed" : code < 500 ? "failed" : code < 600 ? "reverted" : "partial";
  else if (text === "CONFIRMED") state = anyFailed ? "reverted" : "confirmed";
  else state = "pending";
  return { state, transactionHashes: hashes, atomic: typeof record.atomic === "boolean" ? record.atomic : null };
}

/**
 * Polls wallet_getCallsStatus until the batch leaves "pending". Returns the transaction hashes, the
 * last of which carries the action; throws when the batch failed or reverted, or after `timeoutMs`.
 */
export async function waitForCalls(provider: Pick<Eip1193Provider, "request">, id: string, options: { intervalMs?: number; timeoutMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<CallsStatus> {
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const deadline = Date.now() + (options.timeoutMs ?? 180_000);
  for (;;) {
    let status: CallsStatus | null = null;
    try { status = parseCallsStatus(await provider.request({ method: "wallet_getCallsStatus", params: [id] })); } catch { /* Not known yet to the wallet's bundler: ask again. */ }
    if (status && status.state !== "pending") {
      if (status.state === "confirmed" && status.transactionHashes.length) return status;
      if (status.state === "confirmed") throw new Error("The wallet confirmed the batch without a transaction.");
      throw new Error(status.state === "failed" ? "Your wallet could not send the transactions. Nothing was changed." : "The transactions were reverted on chain. See them in your wallet.");
    }
    if (Date.now() > deadline) throw new Error("Your wallet has not confirmed the transactions yet. Check it in your wallet.");
    await sleep(options.intervalMs ?? 1_500);
  }
}

export type BatchPlan = { batch: true; capabilities: WalletCapabilities } | { batch: false; reason: "not_supported" | "single_call" };

/** Whether `calls` go as one batch with this wallet: two calls or more, and a wallet that can run them atomically. */
export function planBatch(calls: readonly unknown[], capabilities: WalletCapabilities): BatchPlan {
  if (calls.length < 2) return { batch: false, reason: "single_call" };
  return canBatch(capabilities) ? { batch: true, capabilities } : { batch: false, reason: "not_supported" };
}

/**
 * Sends `calls` as one EIP-5792 batch and waits until it is confirmed. The caller has applied its
 * gates (chain, geoblock, attestation) and simulated the calls. Returns the batch's transaction hashes.
 */
export async function sendBatch(provider: Pick<Eip1193Provider, "request">, options: SendCallsOptions & { wait?: Parameters<typeof waitForCalls>[2] }): Promise<{ id: string; transactionHashes: string[] }> {
  const params = sendCallsParams(options);
  const id = callsId(await provider.request({ method: "wallet_sendCalls", params: [params] }));
  const status = await waitForCalls(provider, id, options.wait);
  return { id, transactionHashes: status.transactionHashes };
}

/** True for the SDK smart wallets that append the Builder Code themselves (Base Account). */
export const appendsOwnAttribution = (provider: object | null | undefined) => isSmartWallet(provider);

/** A wallet refusal to keep as it is (the user cancelled), versus one worth retrying without an optional capability. */
export function walletCancelled(error: unknown): boolean {
  const record = (error ?? {}) as { code?: unknown; message?: unknown };
  return record.code === 4001 || /user (rejected|denied|cancel)/i.test(typeof record.message === "string" ? record.message : "");
}

/** Errors that say the paymaster (not the calls) was the problem: EIP-5792/ERC-7677 codes 4100/4200/4300/5700, or the word. */
export function paymasterRefused(error: unknown): boolean {
  const record = (error ?? {}) as { code?: unknown; message?: unknown };
  return [4200, 4300, 5700].includes(Number(record.code)) || /paymaster|sponsor/i.test(typeof record.message === "string" ? record.message : "");
}

export type SimulatedCall = { status: "success" | "reverted"; returnData: string; gasUsed: bigint };

/**
 * Runs `calls` one after another from `from` in one simulated block (eth_simulateV1, which both
 * https://sepolia.base.org and https://mainnet.base.org answer, checked 28 Nov 2026), so an action is
 * dry-run after the approval it needs. Nothing is sent. Throws on the first revert with its data, the
 * way an eth_call revert reads (lib/stocks/fund.ts revertData).
 */
export async function simulateCalls(rpc: (method: string, params: unknown[]) => Promise<unknown>, from: string, calls: readonly TransactionCall[], block: string): Promise<SimulatedCall[]> {
  const answer = await rpc("eth_simulateV1", [{ blockStateCalls: [{ calls: calls.map(call => ({ from, to: call.to, data: call.data })) }], validation: false }, block]);
  const blocks = Array.isArray(answer) ? answer as { calls?: unknown }[] : [];
  const results = Array.isArray(blocks[0]?.calls) ? blocks[0].calls as { status?: unknown; returnData?: unknown; gasUsed?: unknown; error?: { message?: unknown; data?: unknown } }[] : null;
  if (!results || results.length !== calls.length) throw new Error("The network could not simulate these transactions.");
  return results.map((result, index) => {
    const returnData = typeof result.returnData === "string" ? result.returnData : "0x";
    if (result.status !== "0x1") {
      const data = typeof result.error?.data === "string" ? result.error.data : returnData;
      const message = typeof result.error?.message === "string" ? result.error.message : "execution reverted";
      throw Object.assign(new Error(/revert/i.test(message) ? message : `execution reverted: ${message}`), { data, callIndex: index });
    }
    return { status: "success", returnData, gasUsed: typeof result.gasUsed === "string" ? BigInt(result.gasUsed) : 0n };
  });
}

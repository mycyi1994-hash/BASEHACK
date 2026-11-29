/**
 * NAV records as the relayer sends them: a settlement request in the engine's shape
 * (lib/engine/settlement.ts), turned into the registry call by the relayer's own planCall
 * (relayer/src/contracts.ts), simulated, then sent from the publisher key. The rehearsal publishes
 * every record this way, and `npm run deploy:sepolia -- --publish-first-record` uses it once to give
 * a fresh stack its first record from the app's own pricing of the live Base feeds.
 */
import type { Address, Hash, Hex, PublicClient, WalletClient } from "viem";
import { planCall, type SettlementRequest } from "../../relayer/src/contracts";
import { PRODUCT_ID } from "./_stack";

export interface NavRecordInput {
  navPerShareMicros: bigint;
  sharesOutstandingMicros?: bigint;
  /** sha256 of the record's composition document (bare hex or 0x-prefixed). */
  holdingsHash: string;
  /** The record's time, unix seconds. */
  effectiveAt: bigint;
}

/** The engine's settlement request for a NAV record. */
export function navRequest(input: NavRecordInput): SettlementRequest {
  const effectiveAt = new Date(Number(input.effectiveAt) * 1000).toISOString();
  return {
    entityType: "nav",
    entityId: `${PRODUCT_ID}:${effectiveAt}`,
    action: "publish_nav",
    productId: PRODUCT_ID,
    navPerShareMicros: input.navPerShareMicros.toString(),
    sharesOutstandingMicros: (input.sharesOutstandingMicros ?? 0n).toString(),
    holdingsHash: input.holdingsHash,
    effectiveAt,
  };
}

/** Publishes one NAV record from the relayer's key, through planCall and a simulation first. */
export async function publishNavAsRelayer(options: { relayer: WalletClient; publicClient: PublicClient; registry: Address; record: NavRecordInput; nonce?: number; gas?: bigint }): Promise<{ hash: Hash; gasUsed: bigint; blockNumber: bigint }> {
  const call = planCall(navRequest(options.record));
  const account = options.relayer.account!;
  await options.publicClient.simulateContract({ address: options.registry, abi: call.abi, functionName: call.functionName as "publishNav", args: call.args as never, account });
  const hash = await options.relayer.writeContract({
    address: options.registry, abi: call.abi, functionName: call.functionName as "publishNav", args: call.args as never, account, chain: options.relayer.chain,
    ...(options.nonce !== undefined ? { nonce: options.nonce } : {}), ...(options.gas ? { gas: options.gas } : {}),
  });
  const receipt = await options.publicClient.waitForTransactionReceipt({ hash, timeout: 300_000 });
  if (receipt.status !== "success") throw new Error(`publishNav reverted: ${hash}`);
  return { hash, gasUsed: receipt.gasUsed, blockNumber: receipt.blockNumber };
}

/** A recognisable holdings hash for a rehearsal record (not a composition document). */
export const rehearsalHoldingsHash = (n: number): Hex => `0x${"5ea1".repeat(15)}${n.toString(16).padStart(4, "0")}` as Hex;

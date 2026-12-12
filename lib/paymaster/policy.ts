/**
 * Which user operations Basegate asks the Coinbase Developer Platform paymaster to sponsor on Base
 * Sepolia, checked by our own proxy (app/api/paymaster/[ticket]/route.ts) before anything is
 * forwarded. CDP's own contract allowlist (set in the CDP Portal, Paymaster → Configuration) is the
 * second line; this one is ours, in code, and stricter:
 *
 * - Base Sepolia only (chain id 84532 in the ERC-7677 request).
 * - Every call the smart account makes goes to one of the contracts pinned in lib/deployment.ts
 *   (generated from onchain/deployments/base-sepolia.json) with one of the selectors the app's own
 *   call builders use, and carries no ETH.
 * - An approval names one of those contracts as the spender and is for less than the unlimited
 *   amount (2^256 − 1): the app only ever approves exact amounts.
 *
 * The calldata decoded is the smart account's: Coinbase Smart Wallet (Base Account) `execute(address,
 * uint256,bytes)` 0xb61d27f6 and `executeBatch((address,uint256,bytes)[])` 0x34fcd5be (coinbase/
 * smart-wallet CoinbaseSmartWallet.sol). ⚠️VERIFY with a real Base Account user operation on Base
 * Sepolia: that its `callData` uses these two functions (with the Builder Code suffix after them). Any
 * other account's calldata is refused, so a wallet we cannot read is never sponsored.
 */
import { decodeFunctionData, parseAbi, type Hex } from "viem";
import type { Deployment } from "../deployment";
import { CALL_DESK_SELECTORS } from "../calls/desk";
import { FUND_SELECTORS, POOL_SELECTORS } from "../stocks/fund";
import { LENDING_SELECTORS } from "../stocks/lending";
import { LIQUIDITY_SELECTORS } from "../stocks/liquidity";
import { RANGE_SELECTORS } from "../stocks/range-liquidity";
import { V4_SELECTORS } from "../stocks/v4-liquidity";

export const SPONSORED_CHAIN_ID = 84532;
const APPROVE = FUND_SELECTORS.approve;
const UNLIMITED = (1n << 256n) - 1n;

export const SMART_ACCOUNT_ABI = parseAbi([
  "function execute(address target, uint256 value, bytes data)",
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
]);

export type SponsorPolicy = { contracts: ReadonlyMap<string, ReadonlySet<string>>; spenders: ReadonlySet<string> };

/** Contract → the selectors a wallet may be sponsored to call on it, from the pins. Empty while nothing is deployed. */
export function sponsorPolicy(pins: Deployment): SponsorPolicy {
  const contracts = new Map<string, Set<string>>();
  const allow = (address: string | null | undefined, ...selectors: string[]) => {
    if (!address) return;
    const key = address.toLowerCase();
    const set = contracts.get(key) ?? new Set<string>();
    for (const selector of selectors) set.add(selector.toLowerCase());
    contracts.set(key, set);
  };
  allow(pins.dollar, APPROVE, FUND_SELECTORS.claim);
  allow(pins.fund, APPROVE, FUND_SELECTORS.invest, FUND_SELECTORS.redeem);
  allow(pins.pool, POOL_SELECTORS.buy, POOL_SELECTORS.sell, LIQUIDITY_SELECTORS.addLiquidity, LIQUIDITY_SELECTORS.removeLiquidity);
  allow(pins.lending, LENDING_SELECTORS.supply, LENDING_SELECTORS.withdraw, LENDING_SELECTORS.supplyCollateral, LENDING_SELECTORS.withdrawCollateral, LENDING_SELECTORS.borrow, LENDING_SELECTORS.repay);
  allow(pins.callDesk, CALL_DESK_SELECTORS.deposit, CALL_DESK_SELECTORS.withdrawDeposit, CALL_DESK_SELECTORS.buyCalls, CALL_DESK_SELECTORS.claim, CALL_DESK_SELECTORS.claimAndDeposit);
  if (pins.v4Pool) {
    allow(pins.v4Pool.hook, V4_SELECTORS.deposit, V4_SELECTORS.cancelDeposit, V4_SELECTORS.claimShares, V4_SELECTORS.withdraw);
    allow(pins.v4Pool.router, V4_SELECTORS.swapExactInput);
  }
  if (pins.rangePool) {
    allow(pins.rangePool.hook, RANGE_SELECTORS.open, RANGE_SELECTORS.openCustom, RANGE_SELECTORS.close);
    allow(pins.rangePool.router, V4_SELECTORS.swapExactInput);
  }
  // Who an approval may name: the contracts that pull tokens.
  const spenders = new Set([pins.fund, pins.pool, pins.lending, pins.callDesk, pins.v4Pool?.hook, pins.v4Pool?.router, pins.rangePool?.hook, pins.rangePool?.router]
    .filter((address): address is string => Boolean(address)).map(address => address.toLowerCase()));
  return { contracts, spenders };
}

export type InnerCall = { target: string; value: bigint; data: string };

/** The calls inside a smart account's callData, or null when it is not execute / executeBatch. Trailing bytes (a Builder Code) are ignored. */
export function decodeAccountCalls(callData: string): InnerCall[] | null {
  if (typeof callData !== "string" || !/^0x[0-9a-f]*$/i.test(callData) || callData.length < 10) return null;
  try {
    const decoded = decodeFunctionData({ abi: SMART_ACCOUNT_ABI, data: callData as Hex });
    if (decoded.functionName === "execute") {
      const [target, value, data] = decoded.args;
      return [{ target: target.toLowerCase(), value, data: data.toLowerCase() }];
    }
    return decoded.args[0].map(call => ({ target: call.target.toLowerCase(), value: call.value, data: call.data.toLowerCase() }));
  } catch {
    return null;
  }
}

export type PolicyVerdict = { ok: true; calls: InnerCall[] } | { ok: false; reason: string };

/** Whether the policy sponsors these calls. */
export function checkCalls(calls: readonly InnerCall[], policy: SponsorPolicy): PolicyVerdict {
  if (!calls.length) return { ok: false, reason: "The operation makes no call." };
  for (const call of calls) {
    const selectors = policy.contracts.get(call.target);
    if (!selectors) return { ok: false, reason: `Calls to ${call.target} are not sponsored.` };
    if (call.value !== 0n) return { ok: false, reason: "Calls that send ETH are not sponsored." };
    const selector = call.data.slice(0, 10);
    if (!selectors.has(selector)) return { ok: false, reason: `That function on ${call.target} is not sponsored.` };
    if (selector === APPROVE) {
      if (call.data.length < 10 + 128) return { ok: false, reason: "The approval is malformed." };
      const spender = `0x${call.data.slice(34, 74)}`;
      const amount = BigInt(`0x${call.data.slice(74, 138)}`);
      if (!policy.spenders.has(spender)) return { ok: false, reason: "Approvals to that spender are not sponsored." };
      if (amount === UNLIMITED) return { ok: false, reason: "Unlimited approvals are not sponsored." };
    }
  }
  return { ok: true, calls: [...calls] };
}

/** The ERC-7677 methods the proxy forwards (pm_getPaymasterStubData, pm_getPaymasterData). */
export const PAYMASTER_METHODS: readonly string[] = ["pm_getPaymasterStubData", "pm_getPaymasterData"];

export type PaymasterRequest = { id: unknown; method: string; sender: string; callData: string; chainId: number; final: boolean };

/**
 * Reads one ERC-7677 JSON-RPC request: params are [userOp, entryPoint, chainId, context]
 * (docs.cdp.coinbase.com/paymaster/reference-troubleshooting/json-rpc-reference). Null when it is not
 * one of the two methods or is malformed. A batch of requests is refused by the caller.
 */
export function readPaymasterRequest(body: unknown): PaymasterRequest | null {
  const record = body as { id?: unknown; method?: unknown; params?: unknown } | null;
  if (!record || typeof record.method !== "string" || !PAYMASTER_METHODS.includes(record.method) || !Array.isArray(record.params)) return null;
  const [userOp, , chainId] = record.params as [{ sender?: unknown; callData?: unknown } | null, unknown, unknown];
  if (!userOp || typeof userOp.sender !== "string" || !/^0x[0-9a-f]{40}$/i.test(userOp.sender) || typeof userOp.callData !== "string") return null;
  const chain = typeof chainId === "string" ? (chainId.startsWith("0x") ? parseInt(chainId, 16) : Number(chainId)) : typeof chainId === "number" ? chainId : NaN;
  if (!Number.isSafeInteger(chain)) return null;
  return { id: record.id ?? null, method: record.method, sender: userOp.sender.toLowerCase(), callData: userOp.callData, chainId: chain, final: record.method === "pm_getPaymasterData" };
}

/** The whole check of one request against the policy: the chain, then the calls. */
export function checkPaymasterRequest(request: PaymasterRequest, policy: SponsorPolicy): PolicyVerdict {
  if (request.chainId !== SPONSORED_CHAIN_ID) return { ok: false, reason: "Only Base Sepolia is sponsored." };
  const calls = decodeAccountCalls(request.callData);
  if (!calls) return { ok: false, reason: "This wallet's operation could not be read, so it is not sponsored." };
  return checkCalls(calls, policy);
}

/** Sponsorship limits; each can be set on the Worker (vars, not secrets). */
export const PAYMASTER_LIMITS = {
  /** Sponsored operations per wallet per UTC day (PAYMASTER_DAILY_PER_WALLET). */
  perWalletPerDay: 20,
  /** Sponsored operations for the whole site per UTC day (PAYMASTER_DAILY_SITE). */
  perSitePerDay: 500,
  /** Requests to the proxy per visitor per minute, stub and final alike. */
  perVisitorPerMinute: 30,
} as const;

export function paymasterLimits(env: { PAYMASTER_DAILY_PER_WALLET?: string; PAYMASTER_DAILY_SITE?: string }) {
  const positive = (value: string | undefined, fallback: number) => { const parsed = Number(value); return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback; };
  return { perWalletPerDay: positive(env.PAYMASTER_DAILY_PER_WALLET, PAYMASTER_LIMITS.perWalletPerDay), perSitePerDay: positive(env.PAYMASTER_DAILY_SITE, PAYMASTER_LIMITS.perSitePerDay), perVisitorPerMinute: PAYMASTER_LIMITS.perVisitorPerMinute };
}

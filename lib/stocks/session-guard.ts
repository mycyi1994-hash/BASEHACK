/**
 * The on-chain US equity session from GrabitSessionGuard (contracts/GrabitSessionGuard.sol) on Base
 * mainnet, read-only. Pinned in lib/deployment.ts (`sessionGuard`); while it is null nothing is read
 * and nothing is shown. The guard computes the same calendar as lib/stocks/market-session.ts on chain
 * (onchain/test/GrabitSessionGuard.test.ts checks every hour of 2026, 2027 and 2028 against it).
 */
import { mainnetDeployment } from "../deployment";
import { batch, chainCheck, hex, type Call } from "./mainnet";
import type { SessionMode } from "./market-session";
import { rpcFetch } from "../rpc/transport";

/** sessionStatus() — checked against the compiled contract in onchain/test/GrabitSessionGuard.test.ts. */
export const SESSION_STATUS_SELECTOR = "0x8d680ecc";

/** GrabitSessionGuard.SessionState, in declaration order. */
export const GUARD_STATES = ["open", "weekend", "holiday", "before_open", "after_close", "calendar_expired", "early_close"] as const;
export type GuardState = (typeof GUARD_STATES)[number];
export type GuardStatus = { state: GuardState; nextOpenAt: string | null; closesAt: string | null; address: string; readAt: string };

const word = (data: string, index: number) => BigInt(`0x${data.slice(2 + index * 64, 2 + (index + 1) * 64)}`);
const instant = (seconds: bigint) => seconds === 0n ? null : new Date(Number(seconds) * 1000).toISOString();

/** Decodes the three words of sessionStatus(). */
export function decodeSessionStatus(value: unknown): Omit<GuardStatus, "address" | "readAt"> {
  const data = hex(value);
  if (data.length !== 2 + 3 * 64) throw new Error("The session guard returned an unexpected answer.");
  const state = GUARD_STATES[Number(word(data, 0))];
  if (!state) throw new Error("The session guard returned an unknown state.");
  return { state, nextOpenAt: instant(word(data, 1)), closesAt: instant(word(data, 2)) };
}

/**
 * The guard's answer now, or null while no guard is pinned. Throws when the read fails. `mode`
 * picks which of the two pinned guards: "extended" (US trading hours, `sessionGuard`) or
 * "feed_hours" (the feeds' live hours, `sessionGuardFeedHours`).
 */
export async function readSessionGuard(fetcher: typeof fetch = rpcFetch, mode: SessionMode = "extended"): Promise<GuardStatus | null> {
  const address = mode === "feed_hours" ? mainnetDeployment().sessionGuardFeedHours : mainnetDeployment().sessionGuard;
  if (!address) return null;
  const calls: Call[] = [{ method: "eth_chainId", params: [] }, { method: "eth_call", params: [{ to: address, data: SESSION_STATUS_SELECTOR }, "latest"] }];
  const results = await batch(calls, fetcher);
  chainCheck(results);
  return { ...decodeSessionStatus(results[1]), address, readAt: new Date().toISOString() };
}

const STATE_TEXT: Record<GuardState, string> = {
  open: "open", weekend: "closed (weekend)", holiday: "closed (NYSE holiday)", before_open: "closed (before 04:00 New York)",
  after_close: "closed (after 20:00 New York)", calendar_expired: "closed (its calendar ends with 2028)",
  early_close: "closed (NYSE early close, from 17:00 New York)",
};

/** One plain sentence on what the contract on Base says. */
export function guardText(status: GuardStatus, formatTime: (iso: string) => string = iso => iso): string {
  const reopens = status.state !== "open" && status.nextOpenAt ? `, reopening ${formatTime(status.nextOpenAt)}` : "";
  return `The session guard on Base says the session is ${STATE_TEXT[status.state]}${reopens}.`;
}

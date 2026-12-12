/**
 * GET /api/v1/session and the MCP tool get_session_status: whether the US equity session is open
 * now, by the app's calendar (lib/stocks/market-session.ts) and by each pinned GrabitSessionGuard
 * on chain, and whether the two agree. The calendar is always computed; a guard that is not pinned
 * says not_deployed and nothing is read; a pinned guard that cannot be read says unavailable with a
 * reason. Nothing here transacts.
 */
import { deployment, mainnetDeployment } from "../deployment";
import { marketSession, type MarketSession, type SessionMode } from "./market-session";
import { guardAgrees, readSessionGuard, readSettlementGuard, type GuardStatus } from "./session-guard";
import { fundRpc, type Rpc } from "./fund";
import { rpcFetch } from "../rpc/transport";
import { cachedRead } from "../read-cache";

export type GuardReading = {
  id: "base-extended" | "base-feed-hours" | "base-sepolia-extended";
  chain: "Base" | "Base Sepolia";
  chainId: 8453 | 84532;
  mode: SessionMode;
  address: string | null;
  status: "live" | "not_deployed" | "unavailable";
  state: GuardStatus["state"] | null;
  nextOpenAt: string | null;
  closesAt: string | null;
  /** Whether the contract and the app's calendar say the same at the moment of the read; null without a read. */
  agreesWithCalendar: boolean | null;
  reason: string | null;
};

export type SessionBody = {
  about: string;
  at: string;
  calendar: Record<SessionMode, MarketSession>;
  guards: GuardReading[];
};

const ABOUT = "Whether the US equity session is open: by the app's NYSE calendar (2026–2028, holidays and early closes included) in two modes, extended (Mon–Fri 04:00–20:00 New York) and feed_hours (Sunday 20:00 to Friday 20:00 New York, when the Coinbase NAV feeds update), and by each GrabitSessionGuard pinned on chain, which computes the same calendar in Solidity.";

const empty = (base: Omit<GuardReading, "status" | "state" | "nextOpenAt" | "closesAt" | "agreesWithCalendar" | "reason">, status: "not_deployed" | "unavailable", reason: string): GuardReading =>
  ({ ...base, status, state: null, nextOpenAt: null, closesAt: null, agreesWithCalendar: null, reason });

async function reading(base: Omit<GuardReading, "status" | "state" | "nextOpenAt" | "closesAt" | "agreesWithCalendar" | "reason">, read: () => Promise<GuardStatus | null>): Promise<GuardReading> {
  if (!base.address) return empty(base, "not_deployed", `Not deployed on ${base.chain} yet.`);
  try {
    const status = await read();
    if (!status) return empty(base, "not_deployed", `Not deployed on ${base.chain} yet.`);
    return { ...base, status: "live", state: status.state, nextOpenAt: status.nextOpenAt, closesAt: status.closesAt, agreesWithCalendar: guardAgrees(status, marketSession(status.readAt, base.mode)), reason: null };
  } catch (error) {
    console.error("Session guard read failed", base.id, (error instanceof Error ? error.message : String(error)).replace(/https?:\/\/\S+/g, "[rpc]"));
    return empty(base, "unavailable", `The contract could not be read from ${base.chain} just now.`);
  }
}

/** The calendar now and every guard, read in parallel. `fetcher` reads Base mainnet, `rpc` Base Sepolia. */
export async function readSessionBody(fetcher: typeof fetch = rpcFetch, rpc: Rpc = fundRpc(), now: Date = new Date()): Promise<SessionBody> {
  const mainnet = mainnetDeployment();
  const guards = await Promise.all([
    reading({ id: "base-extended", chain: "Base", chainId: 8453, mode: "extended", address: mainnet.sessionGuard }, () => readSessionGuard(fetcher, "extended")),
    reading({ id: "base-feed-hours", chain: "Base", chainId: 8453, mode: "feed_hours", address: mainnet.sessionGuardFeedHours }, () => readSessionGuard(fetcher, "feed_hours")),
    reading({ id: "base-sepolia-extended", chain: "Base Sepolia", chainId: 84532, mode: "extended", address: deployment().sessionGuard }, () => readSettlementGuard(rpc)),
  ]);
  return { about: ABOUT, at: now.toISOString(), calendar: { extended: marketSession(now, "extended"), feed_hours: marketSession(now, "feed_hours") }, guards };
}

/** Each Worker isolate reuses a reading for 15 seconds, so a busy page or agent does not read the guards on every request. */
export const SESSION_FRESH_MS = 15_000;
/** The same body for up to 15 seconds per isolate (the API route and the MCP tool share it). */
export async function cachedSessionBody(): Promise<SessionBody> {
  return (await cachedRead("session", () => readSessionBody(), { freshMs: SESSION_FRESH_MS, staleMs: SESSION_FRESH_MS })).value;
}

/**
 * The covered call desk as the public API (GET /api/v1/mag7/calls) and the MCP tool get_mag7_calls
 * serve it: amounts as decimal strings of micros, times as ISO 8601, and the browser's own
 * recomputation of the premium next to the one the contract quotes.
 */
import { DEFAULT_SETTLEMENT_CHAIN } from "../chains";
import { deployedAddress, isDeployed } from "../deployment";
import { CALL_DESK_RULES, checkPremium, readCallDesk, type CallDeskState, type CallEpoch } from "./desk";
import type { Rpc } from "../stocks/fund";

/** The contracts the desk's views read: the desk itself, the fund, the demo dollar and the registry. */
export const isCallDeskDeployed = () => isDeployed("callDesk", "fund", "dollar", "registry");

const iso = (seconds: number) => (seconds > 0 ? new Date(seconds * 1000).toISOString() : null);

export function epochBody(epoch: CallEpoch) {
  return {
    id: epoch.id,
    status: epoch.status,
    startedAt: iso(epoch.startedAt),
    expiry: iso(epoch.expiry),
    startNav: { navMicros: epoch.startNavMicros.toString(), effectiveAt: iso(epoch.startNavEffectiveAt) },
    strikeMicros: epoch.strikeMicros.toString(),
    startPremiumPerShareMicros: epoch.startPremiumMicros.toString(),
    depositedSharesMicros: epoch.depositedShares.toString(),
    soldSharesMicros: epoch.soldShares.toString(),
    availableSharesMicros: (epoch.depositedShares - epoch.soldShares).toString(),
    premiumsMicros: epoch.premiumsMicros.toString(),
    settlement: epoch.settlementSubmittedAt === 0 ? null : {
      navMicros: epoch.settlementNavMicros.toString(),
      effectiveAt: iso(epoch.settlementEffectiveAt),
      submittedAt: iso(epoch.settlementSubmittedAt),
      final: epoch.status === "settled",
      // When settle() can be called: two hours after the record was submitted. Only the first record at
      // or after expiry can be submitted, so nothing replaces it; `replaceableUntil` is the same instant
      // under its earlier name, kept for clients that read it.
      settleableFrom: epoch.status === "live" ? iso(epoch.settlementSubmittedAt + CALL_DESK_RULES.challengeSeconds) : null,
      replaceableUntil: epoch.status === "live" ? iso(epoch.settlementSubmittedAt + CALL_DESK_RULES.challengeSeconds) : null,
      payoutSharesMicros: epoch.status === "settled" ? epoch.payoutShares.toString() : null,
    },
  };
}

export function callDeskBody(state: CallDeskState) {
  const desk = deployedAddress("callDesk");
  const current = state.current;
  const quote = !state.quote ? null
    : state.quote.perShareMicros === null ? { perShareMicros: null, reason: state.quote.reason }
    : (() => {
      const secondsLeft = current ? current.expiry - state.time : 0;
      const check = current ? checkPremium(state.quote.perShareMicros, state.quote.navMicros, current.strikeMicros, secondsLeft, state.terms) : null;
      return {
        perShareMicros: state.quote.perShareMicros.toString(), navMicros: state.quote.navMicros.toString(), navEffectiveAt: iso(state.quote.navEffectiveAt), secondsToExpiry: secondsLeft,
        recomputedPerShareMicros: check ? check.recomputedMicros.toString() : null, recomputationMatches: check ? check.matches : null,
      };
    })();
  return {
    desk: { address: desk, chainId: DEFAULT_SETTLEMENT_CHAIN.chainId, network: DEFAULT_SETTLEMENT_CHAIN.name, explorerUrl: desk ? `${DEFAULT_SETTLEMENT_CHAIN.explorerUrl}/address/${desk}` : null },
    terms: {
      strikeBps: state.terms.strikeBps, volatility: state.terms.volatility, rate: state.terms.rate,
      epochDays: CALL_DESK_RULES.epochSeconds / 86_400, salesCloseHoursBeforeExpiry: CALL_DESK_RULES.salesCloseSeconds / 3_600,
      settlementDelayHours: CALL_DESK_RULES.challengeSeconds / 3_600, challengeHours: CALL_DESK_RULES.challengeSeconds / 3_600, voidAfterDays: CALL_DESK_RULES.voidAfterSeconds / 86_400,
      pricing: "Black–Scholes computed by the contract at the latest NAV (at most an hour old), the time left, and the fixed volatility and rate.",
      settlement: "Cash-settled in MAG7 against the first MAG7 NAV record at or after expiry, which the NAV registry proves and no other record can replace: each call pays shares worth max(NAV − strike, 0). The epoch settles settlementDelayHours after that record is submitted.",
    },
    block: state.block,
    blockTime: iso(state.time),
    pendingEpoch: { id: state.pendingEpoch, depositedSharesMicros: state.pendingDeposited.toString() },
    currentEpoch: current ? epochBody(current) : null,
    quote,
    history: state.history.map(epochBody),
  };
}

/** The desk read now, in the API's shape. */
export async function callsForRequest(options: { rpc?: Rpc } = {}) {
  const { desk } = await readCallDesk(null, options);
  return callDeskBody(desk);
}

/**
 * The cash-secured put desk as the public API (GET /api/v1/mag7/puts) and the MCP tool get_mag7_puts
 * serve it: amounts as decimal strings of micros, times as ISO 8601, and the browser's own
 * recomputation of the premium next to the one the contract quotes.
 */
import { DEFAULT_SETTLEMENT_CHAIN } from "../chains";
import { deployedAddress, isDeployed } from "../deployment";
import { PUT_DESK_RULES, checkPutPremium, readPutDesk, type PutDeskState, type PutEpoch } from "./desk";
import type { Rpc } from "../stocks/fund";

/** The contracts the desk's views read: the desk itself, the fund, the demo dollar and the registry. */
export const isPutDeskDeployed = () => isDeployed("putDesk", "fund", "dollar", "registry");

const iso = (seconds: number) => (seconds > 0 ? new Date(seconds * 1000).toISOString() : null);

export function putEpochBody(epoch: PutEpoch) {
  return {
    id: epoch.id,
    status: epoch.status,
    startedAt: iso(epoch.startedAt),
    expiry: iso(epoch.expiry),
    startNav: { navMicros: epoch.startNavMicros.toString(), effectiveAt: iso(epoch.startNavEffectiveAt) },
    strikeMicros: epoch.strikeMicros.toString(),
    startPremiumPerShareMicros: epoch.startPremiumMicros.toString(),
    collateralMicros: epoch.collateralMicros.toString(),
    capacitySharesMicros: epoch.capacityShares.toString(),
    soldSharesMicros: epoch.soldShares.toString(),
    availableSharesMicros: (epoch.capacityShares - epoch.soldShares).toString(),
    premiumsMicros: epoch.premiumsMicros.toString(),
    settlement: epoch.settlementSubmittedAt === 0 ? null : {
      navMicros: epoch.settlementNavMicros.toString(),
      effectiveAt: iso(epoch.settlementEffectiveAt),
      submittedAt: iso(epoch.settlementSubmittedAt),
      final: epoch.status === "settled",
      // When settle() can be called: two hours after the record was submitted. Only the first record at
      // or after expiry can be submitted, so nothing replaces it; `replaceableUntil` is the same instant
      // under its earlier name, kept for clients that read it.
      settleableFrom: epoch.status === "live" ? iso(epoch.settlementSubmittedAt + PUT_DESK_RULES.challengeSeconds) : null,
      replaceableUntil: epoch.status === "live" ? iso(epoch.settlementSubmittedAt + PUT_DESK_RULES.challengeSeconds) : null,
      payoutMicros: epoch.status === "settled" ? epoch.payoutMicros.toString() : null,
    },
  };
}

export function putDeskBody(state: PutDeskState) {
  const desk = deployedAddress("putDesk");
  const current = state.current;
  const quote = !state.quote ? null
    : state.quote.perShareMicros === null ? { perShareMicros: null, reason: state.quote.reason }
    : (() => {
      const secondsLeft = current ? current.expiry - state.time : 0;
      const check = current ? checkPutPremium(state.quote.perShareMicros, state.quote.navMicros, current.strikeMicros, secondsLeft, state.terms) : null;
      return {
        perShareMicros: state.quote.perShareMicros.toString(), navMicros: state.quote.navMicros.toString(), navEffectiveAt: iso(state.quote.navEffectiveAt), secondsToExpiry: secondsLeft,
        recomputedPerShareMicros: check ? check.recomputedMicros.toString() : null, recomputationMatches: check ? check.matches : null,
      };
    })();
  return {
    desk: { address: desk, chainId: DEFAULT_SETTLEMENT_CHAIN.chainId, network: DEFAULT_SETTLEMENT_CHAIN.name, explorerUrl: desk ? `${DEFAULT_SETTLEMENT_CHAIN.explorerUrl}/address/${desk}` : null },
    terms: {
      strikeBps: state.terms.strikeBps, volatility: state.terms.volatility, rate: state.terms.rate,
      epochDays: PUT_DESK_RULES.epochSeconds / 86_400, salesCloseHoursBeforeExpiry: PUT_DESK_RULES.salesCloseSeconds / 3_600,
      settlementDelayHours: PUT_DESK_RULES.challengeSeconds / 3_600, challengeHours: PUT_DESK_RULES.challengeSeconds / 3_600, voidAfterDays: PUT_DESK_RULES.voidAfterSeconds / 86_400,
      collateral: "Cash-secured in dUSD: an epoch sells puts on at most collateral / strike MAG7 shares, so the puts can never pay more than the collateral.",
      pricing: "Black–Scholes computed by the contract at the latest NAV (at most an hour old), the time left, and the fixed volatility and rate.",
      settlement: "Cash-settled in dUSD against the first MAG7 NAV record at or after expiry, which the NAV registry proves and no other record can replace: each put pays shares × max(strike − NAV, 0). The epoch settles settlementDelayHours after that record is submitted.",
    },
    block: state.block,
    blockTime: iso(state.time),
    pendingEpoch: { id: state.pendingEpoch, collateralMicros: state.pendingCollateral.toString() },
    currentEpoch: current ? putEpochBody(current) : null,
    quote,
    history: state.history.map(putEpochBody),
  };
}

/** The desk read now, in the API's shape. */
export async function putsForRequest(options: { rpc?: Rpc } = {}) {
  const { desk } = await readPutDesk(null, options);
  return putDeskBody(desk);
}

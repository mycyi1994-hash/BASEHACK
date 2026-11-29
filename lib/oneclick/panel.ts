/**
 * What the one-click panel offers at each moment (app/product-ui/OneClickBuy.tsx), pure so every state
 * is tested without a browser (tests/one-click.test.mjs). A control that sends exists in one state
 * only, "review": the Worker var is "true", the visitor is not geoblocked, a wallet is connected, the
 * amount is within the caps, and a live quote has no gate against it. Every other state shows its
 * reason instead of a button that cannot be pressed.
 */
import type { QuotedLeg } from "./route";

export type PanelStep =
  /** `ONE_CLICK_BUY_ENABLED` is not "true": the read-only preview and the "not enabled" notice. */
  | "off"
  /** The US geoblock: the region notice. */
  | "region"
  /** A live quote with a gate against it (session closed, stale feed, paused token, pool off its feed, …): the reasons, nothing to send. */
  | "gated"
  /** No wallet: the connect prompt. */
  | "connect"
  /** The amount is missing, malformed or over a cap: the reason under the amount. */
  | "amount"
  /** Base could not be read: the reason and "Try again". */
  | "unavailable"
  /** The quote is still being read. */
  | "reading"
  /** Everything holds: the review and the Buy button (after the wallet's attestation). */
  | "review";

export function oneClickStep(input: { enabled: boolean; blocked: boolean; connected: boolean; amountProblem: string | null; read: "loading" | "live" | "unavailable"; blockers: readonly string[] }): PanelStep {
  if (!input.enabled) return "off";
  if (input.blocked) return "region";
  if (input.read === "live" && input.blockers.length > 0) return "gated";
  if (!input.connected) return "connect";
  if (input.amountProblem) return "amount";
  if (input.read === "unavailable") return "unavailable";
  if (input.read !== "live") return "reading";
  return "review";
}

/** The USDC the wallet is asked to approve to the router: exactly the legs' total, never more. */
export const approvalMicros = (legs: readonly Pick<QuotedLeg, "amountIn">[]) => legs.reduce((sum, leg) => sum + leg.amountIn, 0n);

/**
 * Why an amount cannot be ordered as typed, or null: the server prepares orders in whole cents, so an
 * amount with a fraction of a cent would be approved for a different total than the one reviewed.
 */
export const centsProblem = (totalMicros: bigint) => totalMicros % 10_000n === 0n ? null : "Enter dollars and cents, with at most two decimals.";

/** The lowest and highest pool fee among the legs, in pips (hundredths of a basis point). */
export function feeRangePips(legs: readonly Pick<QuotedLeg, "feePips">[]): { low: number; high: number } {
  const fees = legs.map(leg => leg.feePips);
  return { low: Math.min(...fees), high: Math.max(...fees) };
}

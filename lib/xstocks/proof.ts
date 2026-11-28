import { DEFAULT_SETTLEMENT_CHAIN } from "../chains";
import { sha256Hex } from "../engine/fixed";
import { XSTOCKS_CHAIN, XSTOCKS_PRODUCT, XSTOCKS_CONSTITUENTS, XSTOCKS_PINNED_ADDRESSES, type Composition } from "./basket";
import { COINBASE_STOCKS } from "./constituents";
import { FEED_MAX_AGE_MS } from "./chainlink-prices";
import { requireDeployed } from "../deployment";
import type { OnchainNav } from "./onchain";

// Public deployment pinned in the browser bundle (lib/deployment.ts); never accepted from an API
// response. The registry throws NotDeployedError while it is not deployed.
export const PROOF_DEPLOYMENT = {
  ...DEFAULT_SETTLEMENT_CHAIN,
  get registry() { return requireDeployed("registry"); },
};
export type Check = { state: "pass" | "fail" | "pending"; detail: string };
export type CompositionVerification = {
  hash: Check; nav: Check; composition: Composition | null;
  /** Actual intermediate values, for showing the browser's work alongside the chain record. */
  computedHash: string; computedNavMicros: string | null;
};
const WAD = 10n ** 18n;
const integer = (value: unknown): value is string => typeof value === "string" && /^(0|[1-9]\d{0,77})$/.test(value);
const date = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Clock difference allowed between the price source and the publisher, both ways. */
export const PRICE_CLOCK_TOLERANCE_MS = 60_000;
/**
 * What a document must describe. `addresses`, when given, pins each symbol's token (lowercase);
 * `feeds` pins each symbol's NAV feed and requires each holding to carry its feed's update time and
 * the token multiplier.
 */
export type ReportProfile = { productId: string; pricingChainIndex: string; symbols: readonly string[]; addresses?: Readonly<Record<string, string>>; feeds?: Readonly<Record<string, string>> };
/** USTX: the seven pinned c-tokens on Base mainnet, each priced from its pinned NAV feed. */
const USTX_PROFILE: ReportProfile = {
  productId: XSTOCKS_PRODUCT.id,
  pricingChainIndex: XSTOCKS_CHAIN.chainIndex,
  symbols: XSTOCKS_CONSTITUENTS.map(item => item.symbol),
  addresses: XSTOCKS_PINNED_ADDRESSES,
  feeds: Object.fromEntries(COINBASE_STOCKS.map(stock => [stock.symbol, stock.feed])),
};

/** The live path always uses the pinned USTX profile. */
export function parseComposition(canonical: string): Composition { return parseReport(canonical, USTX_PROFILE); }

/** Explicit profile for offline examples; it never changes the live deployment. */
export function parseReport(canonical: string, profile: ReportProfile): Composition {
  if (canonical.length > 100_000) throw new Error("Report exceeds the supported size.");
  const doc: unknown = JSON.parse(canonical);
  if (!object(doc) || doc.productId !== profile.productId || doc.pricingChainIndex !== profile.pricingChainIndex
    || !date(doc.asOf) || !date(doc.basketFixedAt) || Date.parse(doc.basketFixedAt) > Date.parse(doc.asOf)
    || !integer(doc.navPerShareMicros) || !Array.isArray(doc.holdings) || doc.holdings.length !== profile.symbols.length) throw new Error("The composition is incomplete or belongs to another basket.");
  const symbols = new Set<string>();
  const addresses = new Set<string>();
  let weight = 0;
  for (const row of doc.holdings) {
    if (!object(row) || typeof row.symbol !== "string" || !profile.symbols.includes(row.symbol)
      || symbols.has(row.symbol) || typeof row.address !== "string" || !/^0x[0-9a-f]{40}$/i.test(row.address) || addresses.has(row.address.toLowerCase())
      || (profile.addresses && profile.addresses[row.symbol] !== row.address.toLowerCase())
      || !integer(row.unitsWad) || BigInt(row.unitsWad) === 0n || !integer(row.priceMicros) || BigInt(row.priceMicros) === 0n
      || !integer(row.valueMicros) || !Number.isInteger(row.weightBps) || Number(row.weightBps) < 0 || Number(row.weightBps) > 10_000
      || !date(row.priceTime) || Date.parse(row.priceTime) > Date.parse(doc.asOf) + 60_000 || typeof row.priceSource !== "string" || !row.priceSource
      || (profile.feeds && (row.feed !== profile.feeds[row.symbol] || !date(row.feedUpdatedAt) || Date.parse(row.feedUpdatedAt) > Date.parse(row.priceTime) + 60_000
        || typeof row.multiplier !== "string" || !/^\d+(\.\d+)?(e-?\d+)?$/.test(row.multiplier)))) throw new Error("A holding has missing, duplicate or invalid fields.");
    symbols.add(row.symbol);
    addresses.add(row.address.toLowerCase());
    weight += Number(row.weightBps);
  }
  if (weight !== 10_000) throw new Error("Holding weights do not total 100%.");
  return doc as Composition;
}

export async function verifyComposition(canonical: string, record: OnchainNav): Promise<CompositionVerification> {
  return verifyReport(canonical, record, USTX_PROFILE, "chain");
}

/** Shared arithmetic and byte checks. Offline records are explicitly not chain evidence. */
export async function verifyReport(canonical: string, record: OnchainNav, profile: ReportProfile, source: "chain" | "example" = "example"): Promise<CompositionVerification> {
  const computedHash = await sha256Hex(canonical);
  const hash: Check = computedHash.toLowerCase() === record.holdingsHash.toLowerCase()
    ? { state: "pass", detail: source === "chain" ? "SHA-256 of the exact document bytes matches the hash read directly from the registry." : "The exact document bytes match the bundled example fingerprint; no chain read was performed." }
    : { state: "fail", detail: "The document bytes do not match the reference fingerprint." };
  let composition: Composition | null = null;
  let computedNavMicros: string | null = null;
  try {
    composition = parseReport(canonical, profile);
    computedNavMicros = composition.holdings.reduce((sum, row) => sum + BigInt(row.unitsWad) * BigInt(row.priceMicros) / WAD, 0n).toString();
    let total = 0n;
    for (const holding of composition.holdings) {
      const value = BigInt(holding.unitsWad) * BigInt(holding.priceMicros) / WAD;
      if (value !== BigInt(holding.valueMicros)) throw new Error(`${holding.symbol}: units × price does not match the stated holding value.`);
      total += value;
    }
    if (total !== BigInt(composition.navPerShareMicros) || total !== BigInt(record.navPerShareMicros)) throw new Error("Recalculated holdings do not sum to both the documented and reference NAV.");
    if (!record.effectiveAt || Math.floor(Date.parse(composition.asOf) / 1000) !== Math.floor(Date.parse(record.effectiveAt) / 1000)) throw new Error("The composition timestamp differs from the reference record.");
    // The record's time stands for its prices: none may be older than it, beyond a minute of clock difference.
    const oldest = Math.min(...composition.holdings.map((holding) => Date.parse(holding.priceTime)));
    if (oldest < Date.parse(composition.asOf) - PRICE_CLOCK_TOLERANCE_MS) throw new Error("A price in the document is older than the record's time.");
    // A NAV-feed price is read at the record's time, but the feed may have last moved hours before:
    // within its 24-hour heartbeat (plus 15 minutes) it is live; beyond it, frozen.
    const feedTimes = composition.holdings.filter(holding => holding.feedUpdatedAt).map(holding => Date.parse(holding.feedUpdatedAt!));
    if (feedTimes.length && Math.min(...feedTimes) < Date.parse(composition.asOf) - FEED_MAX_AGE_MS) throw new Error("A NAV feed in the document had not updated within its heartbeat at the record's time.");
    // The registry only requires each record's time to be later than the last, so a record could claim
    // a future time that the fund and lending market would then treat as fresh; its block time bounds it.
    if (source === "chain" && record.publishedAt && Date.parse(record.effectiveAt) > Date.parse(record.publishedAt) + PRICE_CLOCK_TOLERANCE_MS) throw new Error("The record claims a time later than the block it was written in.");
    return { hash, nav: { state: "pass", detail: `All ${composition.holdings.length} units × price calculations, truncated to micro-dollars per holding, sum exactly to the document and ${source === "chain" ? "on-chain" : "example"} NAV. The effective timestamp also matches, no price is older than it${feedTimes.length ? ", and every NAV feed had updated within its heartbeat" : ""}.` }, composition, computedHash, computedNavMicros };
  } catch (error) {
    return { hash, nav: { state: "fail", detail: error instanceof Error ? error.message : "The NAV could not be recalculated." }, composition, computedHash, computedNavMicros };
  }
}

/**
 * Values a wallet's Coinbase tokenized stocks on Base mainnet with the prices of a published,
 * verified USTX document, and sizes a USTX-weighted basket for a given amount. Integer arithmetic
 * throughout: token units in base units (8 decimals for every c-token), USD in micros.
 */
import type { Composition } from "./basket";
import { CTOKEN_DECIMALS, BASE_MAINNET } from "./constituents";
import { XSTOCK_TOKENS, type WalletBalances } from "./mainnet";
import { deployedAddress } from "../deployment";

/** One whole c-token in base units. */
const TOKEN = 10n ** BigInt(CTOKEN_DECIMALS);
const BPS = 10_000n;

export type PriceRecord = { effectiveAt: string; holdingsHash: string; transactionHash: string | null };
export type WalletRow = { symbol: string; address: string; units: string; priceMicros: string; valueMicros: string; weightBps: number; modelWeightBps: number };
export type WalletValuation = { rows: WalletRow[]; totalMicros: string };

const modelWeight = (composition: Composition, valueMicros: string) => BigInt(composition.navPerShareMicros) === 0n ? 0 : Number(BigInt(valueMicros) * BPS / BigInt(composition.navPerShareMicros));

/** Values each balance at the price the verified document used for the same token address. */
export function valueWallet(balances: WalletBalances, composition: Composition): WalletValuation {
  // A pinned token the verified document does not hold yet (a constituent being added) is left out.
  const held = balances.balances.filter(balance => composition.holdings.some(item => item.address.toLowerCase() === balance.address.toLowerCase())
    || !XSTOCK_TOKENS.some(token => token.address === balance.address.toLowerCase()));
  const rows = held.map(balance => {
    const holding = composition.holdings.find(item => item.address.toLowerCase() === balance.address.toLowerCase());
    if (!holding) throw new Error(`${balance.symbol} is not in the verified document.`);
    const value = BigInt(balance.units) * BigInt(holding.priceMicros) / TOKEN;
    return { symbol: balance.symbol, address: balance.address, units: balance.units, priceMicros: holding.priceMicros, valueMicros: value.toString(), weightBps: 0, modelWeightBps: modelWeight(composition, holding.valueMicros) };
  });
  const total = rows.reduce((sum, row) => sum + BigInt(row.valueMicros), 0n);
  for (const row of rows) row.weightBps = total === 0n ? 0 : Number(BigInt(row.valueMicros) * BPS / total);
  return { rows, totalMicros: total.toString() };
}

export type PlanRow = { symbol: string; address: string; priceMicros: string; modelWeightBps: number; usdMicros: string; units: string };

/** Splits an amount across the tokens in the document's current value weights; units in token base units. */
export function planBasket(amountMicros: bigint, composition: Composition): PlanRow[] {
  if (amountMicros <= 0n) return [];
  const nav = BigInt(composition.navPerShareMicros);
  return composition.holdings.map(holding => {
    const usd = nav === 0n ? 0n : amountMicros * BigInt(holding.valueMicros) / nav;
    return { symbol: holding.symbol, address: holding.address, priceMicros: holding.priceMicros, modelWeightBps: modelWeight(composition, holding.valueMicros), usdMicros: usd.toString(), units: (usd * TOKEN / BigInt(holding.priceMicros)).toString() };
  });
}

/** Parses a dollar amount such as "1,000.50" into micros; returns null for anything else. */
export function parseUsd(input: string): bigint | null {
  const clean = input.replace(/[\s,$]/g, "");
  if (!/^\d{1,12}(\.\d{0,6})?$/.test(clean)) return null;
  const [whole, fraction = ""] = clean.split(".");
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}

/** Base units as a decimal: 18 decimals (basket units per share) unless told otherwise. */
export function formatUnits(units: string, digits = 6, decimals = 18): string {
  const value = BigInt(units);
  const one = 10n ** BigInt(decimals);
  const whole = value / one;
  const fraction = (value % one).toString().padStart(decimals, "0").padEnd(digits, "0").slice(0, digits);
  return `${whole.toLocaleString("en-US")}.${fraction}`;
}

export const STATEMENT_KIND = "ganymede-tokenized-stocks-valuation";

export function buildStatement(balances: WalletBalances, valuation: WalletValuation, record: PriceRecord, now: Date) {
  return {
    kind: STATEMENT_KIND,
    version: 1,
    generatedAt: now.toISOString(),
    owner: balances.owner,
    balances: { network: "Base mainnet", chainId: BASE_MAINNET.chainId, blockNumber: balances.blockNumber, blockTime: balances.blockTime },
    prices: { source: "Published USTX composition document, verified in the browser against Base Sepolia", registry: deployedAddress("registry"), ...record },
    holdings: valuation.rows.map(row => ({ symbol: row.symbol, token: row.address, units: row.units, decimals: CTOKEN_DECIMALS, priceMicros: row.priceMicros, valueMicros: row.valueMicros })),
    totalValueMicros: valuation.totalMicros,
    method: `valueMicros = floor(units × priceMicros / 10^${CTOKEN_DECIMALS}) per token; the total is their sum. Re-read each balanceOf at blockNumber on Base mainnet and each price from the document with this holdingsHash.`,
    scope: `A valuation of the ${XSTOCK_TOKENS.length} Coinbase tokenized stocks in USTX at the recorded prices. It is not an executable quote and does not cover other assets or prove ownership.`,
  };
}

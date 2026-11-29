/**
 * Coinbase's OracleRegistry on Base mainnet: the contract the Coinbase NAV feeds read for each token's
 * multiplier and pause flag (docs.base.org, "List tokenized stocks": "The Onchain Registry that the
 * price feeds read is at 0x3f3E…5CaD"; "Paused (paused = true): the feed stops publishing and holds
 * the last known good value").
 *
 * Interface, from its source verified on Sourcify (exact match, deployed at block 48458435;
 * fixtures/base-tokenized-stocks/oracle-registry-source.json):
 *
 *   getOracleParams(address token) view returns (uint256 multiplier, bool paused)   0xd4197e82
 *
 * `multiplier` is read live from the token's own `multiplier()` (WAD), `paused` is an
 * operator-controlled flag (PAUSER_ROLE, `setOraclePaused`) "signalling to suspend feed publication
 * while a corporate action (stock split, dividend) is in flight". The registry reverts for an
 * address with no `multiplier()`. Recorded for the seven constituents in
 * fixtures/base-tokenized-stocks/oracle-registry-read.json: none paused, multipliers equal to each
 * token's `multiplier()`.
 *
 * The publisher reads every constituent's flag and multiplier at the same block as the feeds, in
 * addition to the Coinbase API's `paused_features` and `multiplier`; a paused constituent, a
 * multiplier that is not the pinned one, or a registry it cannot read, stops the record (fail
 * closed, like the API gate). The one-click buy's check passes no pinned multiplier and reads the
 * pause flag only, as before.
 */
import { COINBASE_STOCKS } from "./constituents";
import { batch, hex, type Call } from "./mainnet";
import { rpcFetch } from "../rpc/transport";

export const ORACLE_REGISTRY = "0x3f3e8cf41cdd3b1d118c16471ab0113dfddd5cad";
export const GET_ORACLE_PARAMS = "0xd4197e82";

export type OracleParams = { symbol: string; token: string; multiplierWad: string; paused: boolean };
export type OracleRegistryRead = { blockNumber: number; registry: string; params: OracleParams[] };

const word = (address: string) => address.toLowerCase().replace(/^0x/, "").padStart(64, "0");

/** Decodes `(uint256 multiplier, bool paused)`; throws on a short answer or a flag that is not a bool. */
export function decodeOracleParams(value: unknown, symbol: string): { multiplierWad: bigint; paused: boolean } {
  const data = hex(value).slice(2);
  if (data.length < 128) throw new Error(`Coinbase's oracle registry returned no parameters for ${symbol}.`);
  const flag = BigInt(`0x${data.slice(64, 128)}`);
  if (flag > 1n) throw new Error(`Coinbase's oracle registry returned an invalid pause flag for ${symbol}.`);
  return { multiplierWad: BigInt(`0x${data.slice(0, 64)}`), paused: flag === 1n };
}

/** Reads each pinned token's parameters from the registry at `blockNumber` (the feeds' block). */
export async function readOracleRegistry(blockNumber: number, fetcher: typeof fetch = rpcFetch, stocks: readonly { symbol: string; token: string }[] = COINBASE_STOCKS): Promise<OracleRegistryRead> {
  const tag = `0x${blockNumber.toString(16)}`;
  const calls: Call[] = stocks.map(stock => ({ method: "eth_call", params: [{ to: ORACLE_REGISTRY, data: `${GET_ORACLE_PARAMS}${word(stock.token)}` }, tag] }));
  const results = await batch(calls, fetcher);
  return {
    blockNumber, registry: ORACLE_REGISTRY,
    params: stocks.map((stock, index) => {
      const { multiplierWad, paused } = decodeOracleParams(results[index], stock.symbol);
      return { symbol: stock.symbol, token: stock.token, multiplierWad: multiplierWad.toString(), paused };
    }),
  };
}

/**
 * How far the registry's multiplier (WAD) may be from a pinned decimal multiplier and still be the
 * same one. The pins are the API's JSON numbers (16 significant digits), so they differ from the WAD
 * by under 1e-15 (fixtures/base-tokenized-stocks/oracle-registry-read.json); a dividend or a split
 * moves a multiplier by far more.
 */
export const MULTIPLIER_TOLERANCE_WAD = 10_000n;

/** "1.0005003893019802" → 1000500389301980200n; null when it is not a plain decimal. */
export function multiplierToWad(value: string): bigint | null {
  if (!/^\d+(\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 10n ** 18n + BigInt(fraction.padEnd(18, "0").slice(0, 18));
}

const wadText = (wad: bigint) => `${wad / 10n ** 18n}.${(wad % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "") || "0"}`;

/**
 * The on-chain gate at `blockNumber`: a blocker per paused constituent, one per constituent whose
 * multiplier in the registry is not the `multiplier` pinned for it (when the entry carries one: the
 * publisher's do, so a corporate action stops the very next record even between two reads of the
 * Coinbase API's token list), or one when the registry cannot be read.
 */
export async function oracleRegistryGate(blockNumber: number, fetcher: typeof fetch = rpcFetch, stocks: readonly { symbol: string; token: string; multiplier?: string }[] = COINBASE_STOCKS): Promise<{ blockers: string[]; read: OracleRegistryRead | null }> {
  try {
    const read = await readOracleRegistry(blockNumber, fetcher, stocks);
    const paused = read.params.filter(entry => entry.paused).map(entry => entry.symbol);
    const blockers = paused.length ? [`${paused.join(", ")} ${paused.length === 1 ? "is" : "are"} paused in Coinbase's oracle registry on Base (block ${blockNumber}): the NAV feed holds its last value during a corporate action`] : [];
    stocks.forEach((stock, index) => {
      if (stock.multiplier === undefined) return;
      const pinned = multiplierToWad(stock.multiplier);
      const onChain = BigInt(read.params[index].multiplierWad);
      const gap = pinned === null ? null : onChain > pinned ? onChain - pinned : pinned - onChain;
      if (gap === null || gap > MULTIPLIER_TOLERANCE_WAD) blockers.push(`${stock.symbol}'s multiplier in Coinbase's oracle registry on Base is ${wadText(onChain)} (block ${blockNumber}), not the pinned ${stock.multiplier}`);
    });
    return { read, blockers };
  } catch (error) {
    return { read: null, blockers: [`Coinbase's oracle registry on Base could not be read at block ${blockNumber}: ${error instanceof Error ? error.message : "unknown error"}`] };
  }
}

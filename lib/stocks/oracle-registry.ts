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
 * The publisher reads every constituent's flag at the same block as the feeds, in addition to the
 * Coinbase API's `paused_features`; a paused constituent, or a registry it cannot read, stops the
 * record (fail closed, like the API gate).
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

/** The publisher's on-chain pause gate: a blocker per paused constituent, or one when the registry cannot be read. */
export async function oracleRegistryGate(blockNumber: number, fetcher: typeof fetch = rpcFetch, stocks: readonly { symbol: string; token: string }[] = COINBASE_STOCKS): Promise<{ blockers: string[]; read: OracleRegistryRead | null }> {
  try {
    const read = await readOracleRegistry(blockNumber, fetcher, stocks);
    const paused = read.params.filter(entry => entry.paused).map(entry => entry.symbol);
    return { read, blockers: paused.length ? [`${paused.join(", ")} ${paused.length === 1 ? "is" : "are"} paused in Coinbase's oracle registry on Base (block ${blockNumber}): the NAV feed holds its last value during a corporate action`] : [] };
  } catch (error) {
    return { read: null, blockers: [`Coinbase's oracle registry on Base could not be read at block ${blockNumber}: ${error instanceof Error ? error.message : "unknown error"}`] };
  }
}

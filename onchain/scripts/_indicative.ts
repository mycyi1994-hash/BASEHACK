/**
 * GrabitIndicativeNav on Base mainnet: its constructor arguments for MAG7 and the pre-flight of the
 * pools it reads, shared by `npm run deploy:mainnet-readonly -- --with-indicative` and
 * `npm run fork:indicative`.
 *
 * The pre-flight is read-only. A Slipstream pool answers `observe([window, 0])` only if its
 * observation ring reaches back over the window; a pool that trades every second needs window + 1
 * slots. Where a pool falls short, the pre-flight says which `increaseObservationCardinalityNext`
 * call would be needed and what it would cost. It never sends one: growing a pool's ring is a
 * transaction to somebody else's contract and needs the user's approval like any other.
 */
import { encodeFunctionData, getAddress, parseAbi, type Address, type PublicClient } from "viem";
import { COINBASE_STOCKS, CTOKEN_DECIMALS } from "../../lib/stocks/constituents";
import { INDICATIVE } from "../../lib/stocks/indicative";
import { POOL_FACTORY, STOCK_POOLS, USDC } from "../../lib/stocks/pool-prices";

export const POOL_ABI = parseAbi([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function tickSpacing() view returns (int24)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, bool unlocked)",
  "function observe(uint32[] secondsAgos) view returns (int56[] tickCumulatives, uint160[] secondsPerLiquidityCumulativeX128s)",
  "function observations(uint256 index) view returns (uint32 blockTimestamp, int56 tickCumulative, uint160 secondsPerLiquidityCumulativeX128, bool initialized)",
  "function increaseObservationCardinalityNext(uint16 observationCardinalityNext)",
]);

/** A new observation slot is one storage write from zero (20,000 gas, 2,100 more for the cold slot). */
const GAS_PER_SLOT = 22_100n;
/** The call itself, its event and the slot0 write: an allowance on top of the slots. */
const GAS_CALL = 50_000n;
const count = (value: number) => value.toLocaleString("en-US");

export interface CardinalityPlan {
  /** Whether the pool answers for the window now. */
  ok: boolean;
  /** Slots a pool trading once a second needs to cover the window: window + 1. */
  needed: number;
  /** The `increaseObservationCardinalityNext` argument that would give them, or null when no call would help or be needed. */
  target: number | null;
  newSlots: number;
  /** The gas that call would take, from the cost of its storage writes. */
  gas: bigint;
  note: string;
}

/**
 * What a pool's observation ring needs for a TWAP over `windowSeconds`. `coversNow` is whether
 * `observe([window, 0])` answers at this block.
 */
export function cardinalityPlan(input: { cardinality: number; cardinalityNext: number; windowSeconds: number; coversNow: boolean }): CardinalityPlan {
  const needed = input.windowSeconds + 1;
  const minutes = Math.round(input.windowSeconds / 60);
  const grow = (): Pick<CardinalityPlan, "target" | "newSlots" | "gas"> => {
    const newSlots = needed - input.cardinalityNext;
    return { target: needed, newSlots, gas: BigInt(newSlots) * GAS_PER_SLOT + GAS_CALL };
  };
  const call = (plan: { target: number | null; newSlots: number; gas: bigint }) => `increaseObservationCardinalityNext(${plan.target}): ${count(plan.newSlots)} new slots, about ${count(Number(plan.gas))} gas`;
  if (input.coversNow) {
    if (input.cardinalityNext >= needed) return { ok: true, needed, target: null, newSlots: 0, gas: 0n, note: `${count(input.cardinality)} observation slots: enough for one observation a second over ${minutes} minutes (${count(needed)}).` };
    const plan = grow();
    return { ok: true, needed, ...plan, note: `Answers for the window now with ${count(input.cardinality)} slots, but a day it trades every second would need ${call(plan)}.` };
  }
  if (input.cardinality >= needed) return { ok: false, needed, target: null, newSlots: 0, gas: 0n, note: `${count(input.cardinality)} slots are enough, but the pool does not answer for the window yet: it has not traded for ${minutes} minutes since they were added, or it cannot be read.` };
  if (input.cardinalityNext >= needed) return { ok: false, needed, target: null, newSlots: 0, gas: 0n, note: `Does not cover ${minutes} minutes yet; it has already asked for ${count(input.cardinalityNext)} slots (${count(input.cardinality)} in use) and grows into them as it trades. Nothing to send.` };
  const plan = grow();
  return { ok: false, needed, ...plan, note: `Does not cover ${minutes} minutes: ${count(input.cardinality)} slots. It would need ${call(plan)}. Not sent.` };
}

export interface PoolCheck {
  symbol: string;
  pool: Address;
  spotTick: number;
  observationCardinality: number;
  observationCardinalityNext: number;
  /** The oldest observation the ring holds, ISO; null when it could not be read. */
  oldestObservationAt: string | null;
  coversWindow: boolean;
  plan: CardinalityPlan;
  /** eth_estimateGas of the call the plan names, when there is one and the node could estimate it. */
  estimatedGas: string | null;
}

/** Reads each pinned pool's observation ring at `blockNumber` and plans what it would need. Read-only. */
export async function indicativePreflight(publicClient: PublicClient, options: { windowSeconds?: number; blockNumber?: bigint; pause?: () => Promise<void> } = {}): Promise<{ windowSeconds: number; ok: boolean; pools: PoolCheck[]; lines: string[] }> {
  const windowSeconds = options.windowSeconds ?? INDICATIVE.windowSeconds;
  const at = options.blockNumber === undefined ? {} : { blockNumber: options.blockNumber };
  const pools: PoolCheck[] = [];
  for (const entry of STOCK_POOLS) {
    const pool = getAddress(entry.pool);
    const [, tick, index, cardinality, cardinalityNext] = await publicClient.readContract({ address: pool, abi: POOL_ABI, functionName: "slot0", ...at });
    let coversWindow = true;
    try { await publicClient.readContract({ address: pool, abi: POOL_ABI, functionName: "observe", args: [[windowSeconds, 0]], ...at }); } catch { coversWindow = false; }
    let oldestObservationAt: string | null = null;
    try {
      let [timestamp, , , initialized] = await publicClient.readContract({ address: pool, abi: POOL_ABI, functionName: "observations", args: [BigInt((index + 1) % cardinality)], ...at });
      if (!initialized) [timestamp, , , initialized] = await publicClient.readContract({ address: pool, abi: POOL_ABI, functionName: "observations", args: [0n], ...at });
      if (initialized) oldestObservationAt = new Date(timestamp * 1000).toISOString();
    } catch { /* informational only */ }
    const plan = cardinalityPlan({ cardinality, cardinalityNext, windowSeconds, coversNow: coversWindow });
    let estimatedGas: string | null = null;
    if (plan.target !== null) {
      // Anyone may grow a pool's ring; the estimate is from an address that holds nothing and sends nothing.
      try { estimatedGas = (await publicClient.estimateGas({ account: "0x000000000000000000000000000000000000dEaD", to: pool, data: encodeFunctionData({ abi: POOL_ABI, functionName: "increaseObservationCardinalityNext", args: [plan.target] }) })).toString(); } catch { /* the formula stands */ }
    }
    pools.push({ symbol: entry.symbol, pool, spotTick: tick, observationCardinality: cardinality, observationCardinalityNext: cardinalityNext, oldestObservationAt, coversWindow, plan, estimatedGas });
    if (options.pause) await options.pause();
  }
  const lines = pools.map(check => `${check.symbol.padEnd(7)} ${check.pool}  ${check.plan.note}${check.oldestObservationAt ? ` Oldest observation ${check.oldestObservationAt}.` : ""}${check.estimatedGas ? ` eth_estimateGas ${check.estimatedGas}.` : ""}`);
  return { windowSeconds, ok: pools.every(check => check.plan.ok), pools, lines };
}

/** What the calls a failed pre-flight names would cost in all, at `maxFeePerGas`. */
export function growthCost(pools: readonly PoolCheck[], maxFeePerGas: bigint): { calls: number; gas: bigint; wei: bigint } {
  const needed = pools.filter(check => !check.plan.ok && check.plan.target !== null);
  const gas = needed.reduce((sum, check) => sum + (check.estimatedGas ? BigInt(check.estimatedGas) : check.plan.gas), 0n);
  return { calls: needed.length, gas, wei: gas * maxFeePerGas };
}

/** The pinned pool and token of each holding, in the holdings' order (the GrabitFeedNav's constituents). */
export function indicativeConstituents(symbols: readonly string[]): { pools: Address[]; tokens: Address[] } {
  const pools: Address[] = [];
  const tokens: Address[] = [];
  for (const symbol of symbols) {
    const stock = COINBASE_STOCKS.find(item => item.symbol === symbol);
    const entry = STOCK_POOLS.find(item => item.symbol === symbol);
    if (!stock || !entry) throw new Error(`${symbol} has no pinned pool: GrabitIndicativeNav needs one for every constituent.`);
    pools.push(getAddress(entry.pool));
    tokens.push(getAddress(stock.token));
  }
  return { pools, tokens };
}

/** GrabitIndicativeNav's constructor arguments for a GrabitFeedNav of `symbols` and the guard around it. */
export function indicativeArguments(feedNav: Address, guard: Address, symbols: readonly string[]) {
  const { pools, tokens } = indicativeConstituents(symbols);
  return [
    getAddress(feedNav), getAddress(guard), getAddress(POOL_FACTORY), pools, tokens, CTOKEN_DECIMALS, getAddress(USDC.address), USDC.decimals,
    INDICATIVE.windowSeconds, INDICATIVE.maxTickDeviation, BigInt(INDICATIVE.maxNavDeviationBps),
  ] as const;
}

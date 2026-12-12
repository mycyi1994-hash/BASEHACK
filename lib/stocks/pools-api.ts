/**
 * The state of MAG7's pools as GET /api/v1/mag7/pools serves it: the constant-product pool, the
 * Uniswap v4 pool and the range pool, read from Base Sepolia, with the last day of trades and the pools' results for their providers from the engine
 * state. A once-a-minute cron (POOLS_CRON) stores a snapshot in the engine state, so the public API
 * serves a recent read from the database instead of reading the chain for each request; a public GET
 * only reads that snapshot, never writes it. While the pool is not deployed the cron does nothing
 * and the API reports NOT_DEPLOYED.
 */
import { EngineRepository } from "../engine/repository";
import type { EngineEnv } from "../engine/types";
import { activityDay, parseActivityIndex } from "./activity";
import { STATE_LP_MARKOUT, STATE_MARKET_ACTIVITY } from "./activity-index";
import { FUND_DEPLOYMENT, POOL_FEE_BPS, fundExplorer } from "./fund";
import { lpTokenValueMicros, poolLaunchedAt, poolValueMicros, readLiquidity, readPoolYield } from "./liquidity";
import { annualizedPer, parseLpMarkout, type LpMarkout, type PoolResult } from "./lp-markout";
import { readV4Pool, v4PoolDeployment, v4ValueMicros } from "./v4-liquidity";
import { rangePoolDeployment, readRangePool } from "./range-liquidity";
import { NOT_DEPLOYED, NotDeployedError, isDeployed, isFundDeployed } from "../deployment";
import { snapshotOrRead, storeSnapshot, type Snapshot } from "./snapshot";

/** Every minute: a snapshot of the pools for the public API. */
export const POOLS_CRON = "* * * * *";
export const STATE_POOLS_SNAPSHOT = "stocks:pools-snapshot";
/** A snapshot this recent is served as it is; an older one is used only when the chain cannot be read. */
export const POOLS_SNAPSHOT_FRESH_MS = 90_000;

type Db = EngineEnv["DB"];
export type PoolsBody = Record<string, unknown>;
export type PoolsRead = Snapshot<PoolsBody>;

const WAD = 10n ** 18n;
/** "6.62" from an 18-decimal fraction: percent to two decimals, rounded toward zero. */
const percent = (wad: bigint) => { const bps = wad * 10_000n / WAD; const sign = bps < 0n ? "-" : ""; const size = bps < 0n ? -bps : bps; return `${sign}${size / 100n}.${(size % 100n).toString().padStart(2, "0")}`; };

/** The last 24 hours of the pool's trades, from the index the scheduled job keeps; null before its first run. */
async function lastDay(db: Db) {
  const index = parseActivityIndex((await new EngineRepository(db).getState(STATE_MARKET_ACTIVITY))?.value);
  if (!index) return null;
  const day = activityDay(index, Date.now());
  return { trades: day.poolTrades, volumeMicros: day.poolVolumeMicros.toString(), feesMicros: day.poolFeesMicros.toString(), complete: day.complete, since: day.since, toBlock: index.toBlock };
}

/** The pools' results for their providers, as the scheduled job last stored them; null before its first run. */
async function lpMarkout(db: Db): Promise<LpMarkout | null> {
  return parseLpMarkout((await new EngineRepository(db).getState(STATE_LP_MARKOUT))?.value);
}

/** One pool's result for its providers, with the same scaled to $10,000 of liquidity at its value now and a year. */
function lpResult(pool: PoolResult, markout: LpMarkout, valueMicros: bigint | null) {
  return {
    trades: pool.trades, volumeMicros: pool.volumeMicros.toString(), resultMicros: pool.resultMicros.toString(),
    arbitrages: pool.arbitrages, arbitrageResultMicros: pool.arbitrageResultMicros.toString(),
    per10kYearMicros: annualizedPer(pool.resultMicros, valueMicros, markout.toTime - markout.fromTime)?.toString() ?? null,
  };
}

/** Whether the pools can be read: the fund and the constant-product pool are deployed. */
export const arePoolsDeployed = () => isFundDeployed() && isDeployed("pool");

/** The pools, their last day and their results for providers, read from the chain and the engine state. */
export async function readPools(db: Db): Promise<PoolsBody> {
  if (!arePoolsDeployed()) throw new NotDeployedError(["pool"]);
  const V4_POOL_DEPLOYMENT = v4PoolDeployment();
  const RANGE_POOL_DEPLOYMENT = rangePoolDeployment();
  const [{ pool }, growth, day, v4, markout, range] = await Promise.all([
    readLiquidity(null),
    readPoolYield().catch(() => null),
    lastDay(db).catch(() => null),
    V4_POOL_DEPLOYMENT ? readV4Pool(V4_POOL_DEPLOYMENT, null).catch(() => null) : Promise.resolve(null),
    lpMarkout(db).catch(() => null),
    RANGE_POOL_DEPLOYMENT ? readRangePool(RANGE_POOL_DEPLOYMENT, null).catch(() => null) : Promise.resolve(null),
  ]);
  const nav = pool.nav.navMicros;
  const priceMicros = pool.sharesMicros > 0n ? pool.dollarsMicros * 1_000_000n / pool.sharesMicros : null;
  const value = nav !== null ? poolValueMicros(pool, nav) : null;
  const pools: unknown[] = [{
    id: "mag7-dusd",
    type: "constant-product",
    address: FUND_DEPLOYMENT.pool,
    block: pool.block,
    tokens: { mag7: FUND_DEPLOYMENT.fund, dusd: FUND_DEPLOYMENT.dollar, decimals: 6 },
    lpToken: { address: FUND_DEPLOYMENT.pool, symbol: "MAG7-LP", decimals: 6, supplyMicros: pool.supply.toString() },
    feeBps: Number(POOL_FEE_BPS),
    reserves: { mag7Micros: pool.sharesMicros.toString(), dusdMicros: pool.dollarsMicros.toString() },
    priceMicros: priceMicros?.toString() ?? null,
    navMicros: nav?.toString() ?? null,
    valueMicros: value?.toString() ?? null,
    lpTokenValueMicros: nav !== null && pool.supply > 0n ? lpTokenValueMicros(pool, nav).toString() : null,
    feeApr: growth && {
      percent: percent(growth.aprWad), wad: growth.aprWad.toString(), growthWad: growth.growthWad.toString(),
      fromBlock: growth.fromBlock, toBlock: growth.toBlock, from: new Date(growth.fromTime * 1000).toISOString(), to: new Date(growth.toTime * 1000).toISOString(),
      lpTokenValueFromMicros: growth.lpValueFromMicros?.toString() ?? null, lpTokenValueToMicros: growth.lpValueToMicros?.toString() ?? null,
      heldValueToMicros: growth.heldValueToMicros?.toString() ?? null,
    },
    last24h: day,
    lpResult: markout && lpResult(markout.constantProduct, markout, value),
    openedAt: poolLaunchedAt(),
    explorerUrl: fundExplorer.address(FUND_DEPLOYMENT.pool),
  }];
  if (V4_POOL_DEPLOYMENT && v4) {
    const { pool: hooked } = v4;
    const hookedValue = hooked.nav.answer !== null ? v4ValueMicros(hooked, hooked.nav.answer) : null;
    pools.push({
      id: "mag7-dusd-v4",
      type: "uniswap-v4-nav-pegged",
      hook: V4_POOL_DEPLOYMENT.hook, poolManager: V4_POOL_DEPLOYMENT.poolManager, router: V4_POOL_DEPLOYMENT.router,
      block: hooked.block,
      tokens: { mag7: V4_POOL_DEPLOYMENT.asset, dusd: V4_POOL_DEPLOYMENT.dollar, decimals: 6 },
      lpToken: { address: V4_POOL_DEPLOYMENT.hook, symbol: "MAG7-V4LP", decimals: 6, supplyMicros: hooked.supply.toString() },
      feePips: hooked.feePips,
      feePipsBySide: hooked.sideFees,
      marketSession: hooked.session,
      holdings: { mag7Micros: hooked.sharesMicros.toString(), dusdMicros: hooked.dollarsMicros.toString() },
      waiting: { mag7Micros: hooked.pending.sharesMicros.toString(), dusdMicros: hooked.pending.dollarsMicros.toString() },
      priceMicros: hooked.priceMicros.toString(),
      navMicros: hooked.nav.answer !== null ? hooked.nav.navMicros.toString() : null,
      valueMicros: hookedValue?.toString() ?? null,
      peggedAt: hooked.peggedAt ? new Date(hooked.peggedAt * 1000).toISOString() : null,
      lpResult: markout && { ...lpResult(markout.v4, markout, hookedValue), repegs: markout.repegs },
      explorerUrl: fundExplorer.address(V4_POOL_DEPLOYMENT.hook),
    });
  }
  if (RANGE_POOL_DEPLOYMENT && range) {
    const { pool: ranged } = range;
    pools.push({
      id: "mag7-dusd-range",
      type: "uniswap-v4-range",
      hook: RANGE_POOL_DEPLOYMENT.hook, poolManager: RANGE_POOL_DEPLOYMENT.poolManager, router: RANGE_POOL_DEPLOYMENT.router, poolId: RANGE_POOL_DEPLOYMENT.poolId,
      block: ranged.block,
      tokens: { mag7: RANGE_POOL_DEPLOYMENT.asset, dusd: RANGE_POOL_DEPLOYMENT.dollar, decimals: 6 },
      feePips: ranged.feePips,
      feePipsBySide: ranged.sideFees,
      marketSession: ranged.session,
      priceMicros: ranged.priceMicros.toString(),
      tick: ranged.tick,
      navMicros: ranged.navMicros?.toString() ?? null,
      navUnavailable: ranged.navReason,
      explorerUrl: fundExplorer.address(RANGE_POOL_DEPLOYMENT.hook),
    });
  }
  return {
    network: FUND_DEPLOYMENT.name,
    chainId: FUND_DEPLOYMENT.chainId,
    pools,
    lpResults: markout && {
      fromBlock: markout.fromBlock, from: new Date(markout.fromTime * 1000).toISOString(),
      toBlock: markout.toBlock, to: new Date(markout.toTime * 1000).toISOString(), navRecords: markout.navRecords,
    },
    rule: "readAt is when Base Sepolia was read: a scheduled job reads the pools every minute and this API serves that read while it is under 90 seconds old (each server instance keeps what it served for up to 30 seconds), reading Base Sepolia itself only when it is older; when Base Sepolia cannot be read, a read up to 10 minutes old is served with stale set to true. Amounts are micros (6 decimals). valueMicros counts MAG7 at the fund's current NAV and dUSD at face value. feeApr is the growth of √(MAG7 × dUSD) per LP token between fromBlock and toBlock (the last seven days, or since the pool opened), which only the 0.3% fee raises, annualised without compounding (past demo-dollar fees, for comparison only; not a forecast or a return); null when it cannot be read. Over the same blocks, lpTokenValueFromMicros and lpTokenValueToMicros value one LP token's part of the reserves at the NAV of each block, and heldValueToMicros values the same MAG7 and dUSD held outside the pool at the later NAV. last24h counts the pool's trades in the market activity index, an arbitrage's included, with the fee they paid in demo dollars; null before the index is built. A v4 pool appears once it is deployed: feePips is its swap fee now in hundredths of a basis point, and waiting holds deposits that become LP tokens at the next NAV record. lpResult compares the pools over the same blocks (lpResults: from the v4 pool's deployment to toBlock, with the MAG7 NAV records published between): each trade's result for the liquidity providers is what the pool took in less what it paid out, MAG7 at the NAV in effect at that trade and dUSD at face value, so it holds the fee less what the trader gained by trading away from the NAV; arbitrageResultMicros is the part from GrabitNavArbitrage's trades, repegs counts the times the v4 hook moved its pool to a new record, and per10kYearMicros scales resultMicros to $10,000 of liquidity at the pool's value now and to a year. null before the scheduled job's first run. The range pool appears once it is deployed: its providers hold bins of their own, so it has no LP token or pooled holdings here; priceMicros and tick are its own, feePips its swap fee now, and navMicros the NAV its hook guards it with, null with navUnavailable saying why when the record is over an hour old and its swaps stop.",
    environment: "Base Sepolia. Demo dollars and MAG7 have no value; not an offer.",
  };
}

/** The cron's job: read both pools and store them for the public API; nothing while they are not deployed. */
export async function runPoolsSnapshot(env: Pick<EngineEnv, "DB">, now: () => number = Date.now): Promise<PoolsRead | null> {
  if (!arePoolsDeployed()) {
    console.log(`Basegate pools snapshot skipped: ${NOT_DEPLOYED}`);
    return null;
  }
  return storeSnapshot(env.DB, STATE_POOLS_SNAPSHOT, await readPools(env.DB), now());
}

/** The pools for a public request: see snapshotOrRead. Reads only. */
export function poolsForRequest(db: Db, staleMs: number, now: () => number = Date.now) {
  return snapshotOrRead(db, STATE_POOLS_SNAPSHOT, () => readPools(db), { freshMs: POOLS_SNAPSHOT_FRESH_MS, staleMs, now });
}

import { engineEnv } from "@/lib/engine/api-helpers";
import { EngineRepository } from "@/lib/engine/repository";
import { cachedRead } from "@/lib/read-cache";
import { traceRpc } from "@/lib/rpc/failover";
import { rpcFetch } from "@/lib/rpc/transport";
import { BASE_MAINNET } from "@/lib/stocks/constituents";
import { deserializeBasket } from "@/lib/stocks/basket";
import { STATE_BASKET } from "@/lib/stocks/cycle";
import { frozenLabel, gaugeUnitsOf, readDexNavGauge, type DexNavGauge, type GaugeUnits } from "@/lib/stocks/dex-nav-gauge";
import { POOL_FACTORY, POOL_TICK_SPACING } from "@/lib/stocks/pool-prices";

export const dynamic = "force-dynamic";

// Any site or app may read this: public Base mainnet state, no cookies, no credentials.
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" };

function json(value: unknown, status: number, cache: string): Response {
  return new Response(JSON.stringify(value, null, 2), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": cache } });
}

/** Each Worker isolate keeps a read for 30 seconds; when Base cannot be read, one up to 10 minutes old is served, marked stale. */
export const GAUGE_FRESH_MS = 30_000;
export const GAUGE_STALE_MS = 10 * 60_000;

const usd = (micros: string) => { const value = BigInt(micros); const size = value < 0n ? -value : value; return `${value < 0n ? "-" : ""}${size / 1_000_000n}.${(size % 1_000_000n).toString().padStart(6, "0")}`; };

class GaugeUnavailable extends Error {}

/** The basket's current fixing, kept by the NAV cycle; none before its first priced run. Reads only. */
async function basketUnits(): Promise<GaugeUnits | null> {
  try {
    const db = engineEnv().DB;
    if (!db) return null;
    const basket = deserializeBasket((await new EngineRepository(db).getState(STATE_BASKET))?.value);
    return gaugeUnitsOf(basket);
  } catch {
    return null;
  }
}

/** The gauge with the endpoints that served it: hosts, or "private:<provider's domain>" (lib/rpc/server.ts); none under a plain fetch. */
async function readGauge(): Promise<DexNavGauge & { rpcHosts: string[] }> {
  const trace = traceRpc((input, init) => rpcFetch(input, { ...init, signal: AbortSignal.timeout(8_000) }));
  const read = await readDexNavGauge(await basketUnits(), { fetcher: trace.fetch });
  if (read.state === "unavailable") throw new GaugeUnavailable(read.reason);
  return { ...read, rpcHosts: trace.served.filter(entry => entry.chainId === BASE_MAINNET.chainId).map(entry => entry.host) };
}

/**
 * Each constituent's deepest Base pool against its Coinbase NAV feed, and the basket's units valued at
 * the pools against the same units at the feeds, read from Base mainnet at readAt. Reads only.
 */
export async function GET() {
  try {
    const { value: gauge, readAt, stale } = await cachedRead("mag7-dex-gauge", readGauge, { freshMs: GAUGE_FRESH_MS, staleMs: GAUGE_STALE_MS });
    const basket = gauge.basket.state === "unavailable" ? gauge.basket : { ...gauge.basket, navUsd: usd(gauge.basket.navMicros), dexUsd: usd(gauge.basket.dexMicros) };
    // Only while the US session is closed: the basket at the pools' TWAP. Indicative, never a NAV.
    const indicative = gauge.indicative === null ? null
      : gauge.indicative.state === "unavailable" ? gauge.indicative
      : { ...gauge.indicative, valueUsd: usd(gauge.indicative.valueMicros), frozenNavUsd: usd(gauge.indicative.frozenNavMicros), notANav: true };
    return json({
      state: gauge.state,
      label: gauge.frozenSince ? frozenLabel(gauge.frozenSince, undefined, gauge.feedsLive) : null,
      frozenSince: gauge.frozenSince,
      feedsLive: gauge.feedsLive,
      session: gauge.session,
      feeds: { source: "Coinbase Chainlink NAV feeds on Base mainnet", ...gauge.feeds },
      pools: { source: "Aerodrome Slipstream c-token/USDC pools on Base mainnet", factory: POOL_FACTORY, tickSpacing: POOL_TICK_SPACING, ...gauge.pools },
      constituents: gauge.rows.map(row => ({ ...row, navUsd: usd(row.navMicros), poolUsd: usd(row.poolMicros) })),
      basket,
      rpc: { chainId: BASE_MAINNET.chainId, hosts: gauge.rpcHosts },
      indicative,
      indicativeRule: "Indicative only, not a NAV: nothing settles on it. Null while the US session is open. While it is closed it is always present, as the value or as state unavailable with the reason: the basket's units valued at each pool's time-weighted average price over windowSeconds: value8 = Σ floor(units × price / 1e18) with 8 decimals, price = 1.0001^(average tick) as dollars per whole token with USDC counted as $1, beside frozenNav8, the same units at the feeds' last answers. state is unavailable, with the reason and no number, when a pool's observations do not cover the window, when a pool's average tick is more than maxTickDeviation ticks from its spot tick, or when the value is more than maxNavDeviationBps from the frozen NAV. contract is the GrabitIndicativeNav contract's own answer at the same block once it is deployed on Base, null until then.",
      rule: "gapBps is (pool − feed) / feed in basis points, positive when the pool is above. The basket's dexMicros is Σ units × pool price and navMicros Σ units × feed answer, with the units of the current basket fixing and the NAV's rounding. USDC counts as $1. The pools trade around the clock; outside the US session the feeds hold their last answer, so state is frozen and frozenSince is the latest feed update. This informs; the publisher's own check is the 1% NAV tolerance in /api/v1/mag7.",
      readAt: new Date(readAt).toISOString(),
      stale,
    }, 200, stale ? "public, max-age=15" : "public, max-age=30");
  } catch (error) {
    const reason = error instanceof GaugeUnavailable ? error.message : "The gauge could not be read.";
    console.error("DEX gauge read failed", reason.replace(/https?:\/\/\S+/g, "[rpc]"));
    return json({ error: reason.replace(/https?:\/\/\S+/g, "[rpc]"), code: "gauge_unavailable", state: "unavailable" }, 503, "no-store");
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

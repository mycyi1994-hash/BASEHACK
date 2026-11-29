/**
 * The public JSON of /api/v1/indexes and /api/v1/indexes/{address}: indexes users created with
 * GrabitIndexFactory on Base mainnet, read from the factory's views and each index's own feed. Reads
 * only; served from a read kept 30 seconds in the isolate (lib/read-cache.ts), an older one up to 10
 * minutes marked stale when Base cannot be read. While the factory is not deployed, both answer 503
 * with code not_deployed.
 */
import { cachedRead } from "../read-cache";
import { rpcFetch } from "../rpc/transport";
import { BASE_MAINNET } from "./constituents";
import { mainnetDeployment, NOT_DEPLOYED_MAINNET } from "../deployment";
import { FactoryNotDeployedError, INDEX_LAUNCH_NAV, baseAddressUrl, readIndex, readIndexList, type IndexDetail, type IndexList } from "./index-builder";
import { INDEX_UNIVERSE } from "./index-universe";

export const INDEXES_FRESH_MS = 30_000;
export const INDEXES_STALE_MS = 10 * 60_000;
export const INDEXES_CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" };

const usd8 = (value: string | null) => {
  if (value === null) return null;
  const amount = BigInt(value);
  return `${amount / 100_000_000n}.${(amount % 100_000_000n).toString().padStart(8, "0")}`;
};

export function indexesJson(value: unknown, status: number, cache = "no-store"): Response {
  return new Response(JSON.stringify(value, null, 2), { status, headers: { ...INDEXES_CORS, "Content-Type": "application/json", "Cache-Control": cache } });
}

/** The body while the factory is not deployed: the state, and the universe an index would be built from. */
export const factoryNotDeployedBody = () => ({
  error: NOT_DEPLOYED_MAINNET, code: "not_deployed", network: BASE_MAINNET.name, chainId: BASE_MAINNET.chainId, what: "GrabitIndexFactory",
  universe: INDEX_UNIVERSE.map(stock => ({ symbol: stock.symbol, name: stock.name, token: stock.token, feed: stock.feed, description: stock.description })),
});

const timed = (fetcher: typeof fetch = rpcFetch): typeof fetch => (input, init) => fetcher(input, { ...init, signal: AbortSignal.timeout(8_000) });
const clean = (error: unknown) => (error instanceof Error ? error.message : "Base could not be read.").replace(/https?:\/\/\S+/g, "[rpc]");

export async function indexListResponse(fetcher?: typeof fetch): Promise<Response> {
  if (!mainnetDeployment().indexFactory) return indexesJson(factoryNotDeployedBody(), 503);
  try {
    const { value, readAt, stale } = await cachedRead<IndexList>("indexes:list", () => readIndexList(timed(fetcher)), { freshMs: INDEXES_FRESH_MS, staleMs: INDEXES_STALE_MS });
    return indexesJson({
      factory: value.factory, chainId: BASE_MAINNET.chainId, total: value.total, shown: value.indexes.length, block: value.blockNumber, blockTime: value.blockTime,
      indexes: value.indexes.map(index => ({ ...index, navUsd: usd8(index.nav), explorerUrl: baseAddressUrl(index.address), page: `/indexes/${index.address}` })),
      rule: `Each index is a GrabitFeedNav: NAV per share = Σ units × the Coinbase NAV feed's answer / 1e18, in 8 decimals, started at ${usd8(INDEX_LAUNCH_NAV.toString())} USD. nav is null when a feed is older than 24 h 15 min or otherwise unusable; status says why.`,
      readAt: new Date(readAt).toISOString(), stale,
    }, 200, stale ? "public, max-age=15" : "public, max-age=30");
  } catch (error) {
    if (error instanceof FactoryNotDeployedError) return indexesJson(factoryNotDeployedBody(), 503);
    console.error("Index list read failed", clean(error));
    return indexesJson({ error: clean(error), code: "unavailable" }, 503);
  }
}

export async function indexDetailResponse(address: string, fetcher?: typeof fetch): Promise<Response> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return indexesJson({ error: "Give an index address: 0x followed by 40 hexadecimal characters.", code: "invalid_address" }, 400);
  if (!mainnetDeployment().indexFactory) return indexesJson(factoryNotDeployedBody(), 503);
  try {
    const key = `indexes:${address.toLowerCase()}`;
    const { value, readAt, stale } = await cachedRead<IndexDetail | null>(key, () => readIndex(address, timed(fetcher)), { freshMs: INDEXES_FRESH_MS, staleMs: INDEXES_STALE_MS });
    if (!value) return indexesJson({ error: "No index made by the factory has this address.", code: "not_found" }, 404, "public, max-age=30");
    return indexesJson({
      ...value, chainId: BASE_MAINNET.chainId, navUsd: usd8(value.onchain.nav), explorerUrl: baseAddressUrl(value.address),
      rule: "onchain is the index contract's navStatus(); recomputed is Σ floor(unitsWad × answer / 1e18) from each feed's latestRoundData() at the same block, which must equal it.",
      readAt: new Date(readAt).toISOString(), stale,
    }, 200, stale ? "public, max-age=15" : "public, max-age=30");
  } catch (error) {
    if (error instanceof FactoryNotDeployedError) return indexesJson(factoryNotDeployedBody(), 503);
    console.error("Index read failed", clean(error));
    return indexesJson({ error: clean(error), code: "unavailable" }, 503);
  }
}

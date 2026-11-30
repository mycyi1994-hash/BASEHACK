import { engineEnv } from "@/lib/engine/api-helpers";
import { EngineRepository } from "@/lib/engine/repository";
import { FUND_DEPLOYMENT } from "@/lib/stocks/fund";
import { teamWallets } from "@/lib/stocks/team-wallets";
import { NOT_DEPLOYED, NOT_DEPLOYED_MAINNET, deployedAddress, isFundDeployed, mainnetDeployment, notDeployedBody } from "@/lib/deployment";
import { STATE_USAGE, distinctWallets, parseUsage, summarizeUsage, type IndexUsage, type Usage } from "@/lib/stocks/usage";
import { ASK_COUNT_KEY } from "@/lib/assistant/ask";
import { cachedRead } from "@/lib/read-cache";
import { rpcFetch } from "@/lib/rpc/transport";
import { INDEX_LIST_LIMIT, readIndexList, type IndexList } from "@/lib/stocks/index-builder";
import { INDEXES_FRESH_MS, INDEXES_STALE_MS } from "@/lib/stocks/indexes-api";

export const dynamic = "force-dynamic";

// Any site or app may read this: public chain events, no cookies, no credentials.
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" };

function json(value: unknown, status: number, cache: string): Response {
  return new Response(JSON.stringify(value, null, 2), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": cache } });
}

const RULE = "Every event of the MAG7 fund, both MAG7/dUSD pools, the lending market and the covered call desk and the cash-secured put desk on Base Sepolia from fromBlock to toBlock, as GET /api/v1/mag7/activity reads them, one action per row. outside counts wallets that are not in teamWallets: how many, how many acted in the last 7 days, their actions and the demo dollars their trades moved (orders at the fund and in both pools, and arbitrage). team counts the wallets in teamWallets: the administrator, the relayer, the arbitrage keeper, the test ETH faucet and the team's end-to-end test wallet. Wallets we do not know of may still be ours from earlier manual testing. callDesk counts the call desk's deposits, withdrawals, calls bought and claims, the wallets outside the team's that made them and the premiums those wallets paid; putDesk counts the put desk's the same way, with puts bought. indexes counts the indexes created with GrabitIndexFactory on Base mainnet, from the factory's views, and their creators among the newest 50. distinctWallets counts each wallet outside the team's once across both chains. askGrabit counts the questions asked of the site's assistant since its since date. Amounts are micros (6 decimals). A part that cannot be read has state unavailable and a reason.";

type Part<T> = ({ state: "live" | "stale" } & T) | { state: "unavailable"; reason: string };

/** Indexes created on Base mainnet, from the factory's views (shared with GET /api/v1/indexes). */
async function indexUsage(): Promise<{ part: Part<{ total: number; counted: number; creators: number; factory: string; readAt: string }>; usage: IndexUsage | null }> {
  if (!mainnetDeployment().indexFactory) return { part: { state: "unavailable", reason: `GrabitIndexFactory: ${NOT_DEPLOYED_MAINNET}` }, usage: null };
  try {
    const { value, readAt, stale } = await cachedRead<IndexList>("indexes:list", () => readIndexList((input, init) => rpcFetch(input, { ...init, signal: AbortSignal.timeout(8_000) })), { freshMs: INDEXES_FRESH_MS, staleMs: INDEXES_STALE_MS });
    const creators = [...new Set(value.indexes.map(index => index.creator))];
    const team = teamWallets();
    return {
      part: { state: stale ? "stale" : "live", total: value.total, counted: Math.min(value.total, INDEX_LIST_LIMIT), creators: creators.filter(creator => !(creator in team)).length, factory: value.factory, readAt: new Date(readAt).toISOString() },
      usage: { total: value.total, counted: value.indexes.length, creators },
    };
  } catch {
    return { part: { state: "unavailable", reason: "Base mainnet could not be read just now." }, usage: null };
  }
}

/**
 * Usage since launch, the team's and tests' wallets apart: the MAG7 contracts and the covered call desk
 * on Base Sepolia, and the indexes created on Base mainnet. Reads only.
 */
export async function GET() {
  const sepolia = isFundDeployed();
  if (!sepolia && !mainnetDeployment().indexFactory) return json(notDeployedBody(), 503, "no-store");
  try {
    let usage: Usage | null = null;
    let asked = 0;
    if (sepolia) {
      const repo = new EngineRepository(engineEnv().DB);
      const [state, count] = await Promise.all([repo.getState(STATE_USAGE), repo.getState(ASK_COUNT_KEY)]);
      usage = parseUsage(state?.value);
      asked = Number(count?.value ?? 0);
    }
    const indexes = await indexUsage();
    if (sepolia && !usage && indexes.part.state === "unavailable") return json({ error: "Usage is still being read from Base Sepolia. Try again in a few minutes.", code: "usage_unavailable" }, 503, "no-store");
    const summary = usage ? summarizeUsage(usage, Date.now()) : null;
    const { callDesk, putDesk, ...settlement } = summary ?? { callDesk: null, putDesk: null };
    return json({
      network: FUND_DEPLOYMENT.name,
      chainId: FUND_DEPLOYMENT.chainId,
      baseSepolia: summary ? { state: "live" } : { state: "unavailable", reason: sepolia ? "Usage is still being read from Base Sepolia." : NOT_DEPLOYED },
      ...settlement,
      callDesk: !deployedAddress("callDesk") ? { state: "unavailable", reason: `GrabitCallDesk: ${NOT_DEPLOYED}` } : callDesk ? { state: "live", ...callDesk } : { state: "unavailable", reason: "Usage is still being read from Base Sepolia." },
      putDesk: !deployedAddress("putDesk") ? { state: "unavailable", reason: `GrabitPutDesk: ${NOT_DEPLOYED}` } : putDesk ? { state: "live", ...putDesk } : { state: "unavailable", reason: "Usage is still being read from Base Sepolia." },
      indexes: indexes.part,
      distinctWallets: distinctWallets(usage, indexes.usage),
      askGrabit: { questions: asked, since: "2026-10-03" },
      rule: RULE,
      teamWallets: teamWallets(),
      environment: "Base Sepolia: demo dollars and MAG7 have no value. Base mainnet: indexes are read-only price contracts that hold nothing.",
    }, 200, "public, max-age=60");
  } catch (error) {
    console.error("Public usage read failed", error instanceof Error ? error.message : String(error));
    return json({ error: "Usage is unavailable right now.", code: "usage_unavailable" }, 503, "no-store");
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

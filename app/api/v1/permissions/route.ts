import { cachedRead } from "@/lib/read-cache";
import { fundRpc } from "@/lib/stocks/fund";
import { permissionStates, permissionsBody, readPermissions } from "@/lib/stocks/permissions";

export const dynamic = "force-dynamic";

// Any site or app may read this: public chain state, no cookies, no credentials.
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" };

function json(value: unknown, status: number, cache: string): Response {
  return new Response(JSON.stringify(value, null, 2), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": cache } });
}

/** Each Worker isolate keeps what it read for a minute; when Base Sepolia cannot be read, a read up to 10 minutes old is served, marked stale. */
export const PERMISSIONS_FRESH_MS = 60_000;
export const PERMISSIONS_STALE_MS = 10 * 60_000;

/**
 * Who can do what to each contract: its keys, what each can and cannot do, and, for deployed
 * contracts, who holds each key and whether it is paused, read from Base Sepolia. While nothing is
 * deployed every contract says so and nothing is read.
 */
export async function GET() {
  const pinned = permissionStates();
  if (!pinned.some(state => state.chain === "Base Sepolia" && state.status !== "not_deployed")) return json({ ...permissionsBody(pinned), readAt: null, stale: false }, 200, "public, max-age=60");
  try {
    const { value, readAt, stale } = await cachedRead("permissions", () => readPermissions(fundRpc()), { freshMs: PERMISSIONS_FRESH_MS, staleMs: PERMISSIONS_STALE_MS });
    return json({ ...permissionsBody(value), readAt: new Date(readAt).toISOString(), stale }, 200, stale ? "public, max-age=15" : "public, max-age=60");
  } catch (error) {
    console.error("Public permissions read failed", (error instanceof Error ? error.message : String(error)).replace(/https?:\/\/\S+/g, "[rpc]"));
    return json({ error: "The contracts' roles on Base Sepolia could not be read. Try again shortly.", code: "permissions_unavailable" }, 503, "no-store");
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

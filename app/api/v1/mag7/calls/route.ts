import { cachedRead } from "@/lib/read-cache";
import { callsForRequest, isCallDeskDeployed } from "@/lib/calls/api";
import { notDeployedBody } from "@/lib/deployment";

export const dynamic = "force-dynamic";

// Any site or app may read this: public chain state, no cookies, no credentials.
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" };

function json(value: unknown, status: number, cache: string): Response {
  return new Response(JSON.stringify(value, null, 2), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": cache } });
}

/** Each Worker isolate keeps what it read for 30 seconds; when Base Sepolia cannot be read, a read up to 10 minutes old is served, marked stale. */
export const CALLS_FRESH_MS = 30_000;
export const CALLS_STALE_MS = 10 * 60_000;

/** The MAG7 covered call desk on Base Sepolia: its terms, the current epoch, the price of a call now and the settled epochs. Reads only. */
export async function GET() {
  if (!isCallDeskDeployed()) return json(notDeployedBody(), 503, "no-store");
  try {
    const { value, readAt, stale } = await cachedRead("mag7-calls", () => callsForRequest(), { freshMs: CALLS_FRESH_MS, staleMs: CALLS_STALE_MS });
    return json({ ...value, readAt: new Date(readAt).toISOString(), stale }, 200, stale ? "public, max-age=15" : "public, max-age=30");
  } catch (error) {
    console.error("Public covered call read failed", (error instanceof Error ? error.message : String(error)).replace(/https?:\/\/\S+/g, "[rpc]"));
    return json({ error: "The covered call desk on Base Sepolia could not be read. Try again shortly.", code: "calls_unavailable" }, 503, "no-store");
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

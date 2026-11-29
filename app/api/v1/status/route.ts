import { engineEnv } from "@/lib/engine/api-helpers";
import { cachedRead } from "@/lib/read-cache";
import { STATUS_FRESH_MS, readStatus } from "@/lib/status";

export const dynamic = "force-dynamic";

// Any site or app may read this: operational state, no cookies, no credentials, nothing secret.
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" };

/**
 * Whether the system is alive now (lib/status.ts): the last NAV record and its age, the last record
 * attempt with its outcome and each gate's verdict, the next session open or close, the scheduled
 * jobs' heartbeats, the settlement RPC and relayer, which pins are filled and the build's commit.
 * Always 200: a part that is down says so in its own `state` and `reason`. Each Worker isolate keeps
 * the report for ten seconds. Reads only.
 */
export async function GET() {
  const { value } = await cachedRead("status", () => readStatus(engineEnv()), { freshMs: STATUS_FRESH_MS, staleMs: STATUS_FRESH_MS });
  return new Response(JSON.stringify(value, null, 2), { status: 200, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=10" } });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

import { cachedSessionBody } from "@/lib/stocks/session-api";

export const dynamic = "force-dynamic";

// Any site or app may read this: the calendar and public chain state, no cookies, no credentials.
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" };

/**
 * Whether the US equity session is open now: the app's calendar in both modes, and each session
 * guard pinned on Base and Base Sepolia, read live, with whether it agrees with the calendar. A guard
 * that cannot be read is marked unavailable with a reason; the response itself is always 200.
 */
export async function GET() {
  const body = await cachedSessionBody();
  return new Response(JSON.stringify(body, null, 2), { status: 200, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=15" } });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

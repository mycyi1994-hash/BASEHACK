import { engineEnv, isSameSiteRequest, noStoreJson, visitorOf } from "@/lib/engine/api-helpers";
import { routeGeoblock } from "@/lib/geoblock";
import { oneClickConfig } from "@/lib/oneclick/route";
import { oneClickQuote, type QuoteBody } from "@/lib/oneclick/server";

export const dynamic = "force-dynamic";

/**
 * The server's quote and checks for a one-click basket order on Base mainnet (lib/oneclick/server.ts).
 * Same-site, US geoblock (451). Enabled by the owner's decision of 29 Nov 2026 (ONE_CLICK_BUY_ENABLED
 * is "true" in vite.config.ts): `intent: "sign"` needs the attestation, passes the caps and gates and
 * returns the calls for the visitor's own wallet. With the var at "false" (set it there and redeploy)
 * `intent: "sign"` answers 403 one_click_disabled and only the read-only preview is served.
 */
export async function POST(request: Request) {
  if (!isSameSiteRequest(request)) return noStoreJson({ error: "Same-origin request required" }, { status: 403 });
  const blocked = await routeGeoblock(request);
  if (blocked) return blocked;
  let body: QuoteBody = {};
  try { body = await request.json() as QuoteBody; } catch { /* Refused below as a bad target. */ }
  const env = engineEnv();
  return oneClickQuote(body, { db: env.DB, config: oneClickConfig(env), visitor: visitorOf(request), now: new Date() });
}

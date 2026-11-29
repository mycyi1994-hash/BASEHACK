import { engineEnv, visitorOf } from "@/lib/engine/api-helpers";
import { deployment } from "@/lib/deployment";
import { routeGeoblock } from "@/lib/geoblock";
import { paymasterLimits } from "@/lib/paymaster/policy";
import { PAYMASTER_CORS, proxyPaymaster } from "@/lib/paymaster/proxy";

export const dynamic = "force-dynamic";

/**
 * The ERC-7677 paymaster URL a wallet is given for gas on Base Sepolia (lib/paymaster/proxy.ts):
 * checked against our policy, then forwarded to the CDP paymaster kept in the Worker secret
 * CDP_PAYMASTER_URL. 404 while that secret is unset. Called by the wallet, from any origin.
 */
export async function POST(request: Request, { params }: { params: Promise<{ ticket: string }> }) {
  const blocked = await routeGeoblock(request);
  if (blocked) return blocked;
  const env = engineEnv();
  let body: unknown = null;
  try { body = await request.json(); } catch { /* Answered as an invalid request below. */ }
  return proxyPaymaster({
    paymasterUrl: env.CDP_PAYMASTER_URL, db: env.DB, ticket: (await params).ticket, body, visitor: visitorOf(request), now: new Date(),
    pins: deployment(), limits: paymasterLimits(env),
  });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: PAYMASTER_CORS });
}

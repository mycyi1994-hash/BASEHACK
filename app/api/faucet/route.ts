import { engineEnv, isSameSiteRequest, noStoreJson, visitorOf } from "@/lib/engine/api-helpers";
import { FaucetError, dripGas, faucetSender } from "@/lib/faucet";
import { routeGeoblock } from "@/lib/geoblock";

export const dynamic = "force-dynamic";

/** Sends a first-time wallet a little test ETH for network fees. Same-site only. */
export async function POST(request: Request) {
  if (!isSameSiteRequest(request)) return noStoreJson({ error: "Same-origin request required" }, { status: 403 });
  const blocked = await routeGeoblock(request);
  if (blocked) return blocked;
  try {
    const env = engineEnv();
    if (!env.FAUCET_PRIVATE_KEY) throw new FaucetError("Test ETH is not available here. Use a Base Sepolia faucet.", 503, "not_configured");
    let body: { address?: unknown };
    try { body = await request.json() as { address?: unknown }; } catch { throw new FaucetError("Send a wallet address.", 400, "bad_address"); }
    const visitor = visitorOf(request);
    return noStoreJson(await dripGas({ db: env.DB, address: body?.address, visitor, now: new Date(), send: faucetSender(env.FAUCET_PRIVATE_KEY) }));
  } catch (error) {
    if (error instanceof FaucetError) return noStoreJson({ error: error.message, code: error.code }, { status: error.status });
    console.error("Faucet failed", error instanceof Error ? error.name : "error");
    return noStoreJson({ error: "Test ETH is unavailable right now. Use a Base Sepolia faucet.", code: "failed" }, { status: 500 });
  }
}

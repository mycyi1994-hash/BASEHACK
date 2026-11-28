import { engineEnv, isSameSiteRequest, noStoreJson } from "@/lib/engine/api-helpers";
import { routeGeoblock } from "@/lib/geoblock";
import { issueTicket } from "@/lib/paymaster/ticket";

export const dynamic = "force-dynamic";

/**
 * The paymaster URL for one wallet today (lib/paymaster/ticket.ts), for the page to pass to the
 * wallet as the EIP-5792 paymasterService capability. Same-site only, after the US geoblock (451) and
 * with the visitor's attestation ("I am not a U.S. person and I am not in the United States"), which
 * the page sends as `attested: true` and the `x-grabit-attested` header. 404 while no paymaster is
 * configured, so the page offers no sponsorship and says gas is paid by the wallet.
 */
export async function POST(request: Request) {
  if (!isSameSiteRequest(request)) return noStoreJson({ error: "Same-origin request required" }, { status: 403 });
  const blocked = await routeGeoblock(request);
  if (blocked) return blocked;
  const secret = engineEnv().CDP_PAYMASTER_URL;
  if (!secret) return noStoreJson({ error: "Gas sponsorship is not configured here.", code: "not_configured" }, { status: 404 });
  let body: { address?: unknown; attested?: unknown } = {};
  try { body = await request.json() as typeof body; } catch { /* Refused below. */ }
  if (body.attested !== true || request.headers.get("x-grabit-attested") !== "1") return noStoreJson({ error: "Confirm that you are not a U.S. person and not in the United States first.", code: "attestation_required" }, { status: 403 });
  if (typeof body.address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(body.address)) return noStoreJson({ error: "Send a wallet address.", code: "bad_address" }, { status: 400 });
  const ticket = await issueTicket(secret, body.address);
  return noStoreJson({ url: `${new URL(request.url).origin}/api/paymaster/${ticket}`, expires: "00:00 UTC" });
}

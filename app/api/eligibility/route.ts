import { noStoreJson } from "@/lib/engine/api-helpers";
import { ATTESTATION_TEXT, eligibilityOf, requestCountry } from "@/lib/geoblock";

export const dynamic = "force-dynamic";

/**
 * Whether this visitor may transact here, from the country Cloudflare put on the request
 * (lib/geoblock.ts). The pages read it to replace transacting controls with a notice; the Worker
 * enforces the same rule on every transacting path. No cookie, no fingerprint, nothing stored.
 */
export function GET(request: Request) {
  const eligibility = eligibilityOf(requestCountry(request));
  return noStoreJson({ ...eligibility, attestation: ATTESTATION_TEXT }, { headers: { Vary: "CF-IPCountry" } });
}

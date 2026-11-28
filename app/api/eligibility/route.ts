import { engineEnv, noStoreJson } from "@/lib/engine/api-helpers";
import { builderCodeSuffix } from "@/lib/builder-code";
import { ATTESTATION_TEXT, eligibilityOf, requestCountry } from "@/lib/geoblock";

export const dynamic = "force-dynamic";

/**
 * Whether this visitor may transact here, from the country Cloudflare put on the request
 * (lib/geoblock.ts). The pages read it to replace transacting controls with a notice; the Worker
 * enforces the same rule on every transacting path. No cookie, no fingerprint, nothing stored. It
 * also carries the deployment's Builder Code suffix (BASE_BUILDER_CODE), which the wallet flows append.
 */
export function GET(request: Request) {
  const eligibility = eligibilityOf(requestCountry(request));
  // The Builder Code suffix the page's wallet flows append to calldata; null when none is configured.
  const builderDataSuffix = builderCodeSuffix(engineEnv().BASE_BUILDER_CODE);
  return noStoreJson({ ...eligibility, attestation: ATTESTATION_TEXT, builderDataSuffix }, { headers: { Vary: "CF-IPCountry" } });
}

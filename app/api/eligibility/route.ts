import { engineEnv, noStoreJson } from "@/lib/engine/api-helpers";
import { builderCodeSuffix } from "@/lib/builder-code";
import { oneClickConfig } from "@/lib/oneclick/route";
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
  const env = engineEnv();
  const builderDataSuffix = builderCodeSuffix(env.BASE_BUILDER_CODE);
  // Whether gas on Base Sepolia can be sponsored: only that a paymaster is configured, never its URL.
  const paymaster = Boolean(env.CDP_PAYMASTER_URL);
  // The one-click basket buy on Base mainnet with its caps: on since the owner's decision of 29 Nov 2026
  // (ONE_CLICK_BUY_ENABLED is "true" in vite.config.ts), off for any other value of the var.
  const oneClick = oneClickConfig(env);
  return noStoreJson({ ...eligibility, attestation: ATTESTATION_TEXT, builderDataSuffix, paymaster, oneClick }, { headers: { Vary: "CF-IPCountry" } });
}

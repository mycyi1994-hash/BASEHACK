/**
 * DEV_COUNTRY_OVERRIDE: the country `vinext dev` reports instead of Cloudflare's, for local QA of the
 * transacting pages from a host whose own country is geoblocked (Miniflare's `cf` object says "US").
 *
 * It is a compile-time constant, not a Worker variable: Vite replaces `__DEV_COUNTRY_OVERRIDE__` in
 * `worker/index.ts` with the string this returns. For any command but the dev server (`serve`) the
 * string is empty whatever the environment holds, so a built Worker contains no override and reads no
 * variable for one: nothing set on a deployed Worker can change its country.
 */
export function devCountryDefine(command: string, env: Record<string, string | undefined>): string {
  if (command !== "serve") return "";
  const country = (env.DEV_COUNTRY_OVERRIDE ?? "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(country) ? country : "";
}

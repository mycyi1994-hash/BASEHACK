/**
 * The US geoblock. The quest FAQ says "projects that enable trading for US users are not eligible",
 * and Coinbase's tokenized stocks are for persons in eligible jurisdictions outside the U.S.
 * (docs/BASE_PLAN.md §1). So every path that helps a visitor transact is closed to requests from the
 * United States and its territories, and the pages that read stay open to everyone.
 *
 * The country is the one Cloudflare puts on the request (`request.cf.country`, or the `CF-IPCountry`
 * header). It is a network location, not an identity: a VPN changes it. The page's attestation ("I am
 * not a U.S. person and I am not in the United States") is a convenience for honest visitors, kept in
 * localStorage, and no security control.
 */

/** ISO 3166-1 alpha-2: the United States, Puerto Rico, Guam, the US Virgin Islands, American Samoa, the Northern Mariana Islands and the US Minor Outlying Islands. */
export const BLOCKED_COUNTRIES: readonly string[] = ["US", "PR", "GU", "VI", "AS", "MP", "UM"];

/**
 * A request with no country (local development, or Cloudflare's "XX" for unknown and "T1" for Tor):
 * "attestation" lets it transact once the visitor attests, as every visitor must; "block" closes it.
 */
export const UNKNOWN_COUNTRY_POLICY: "attestation" | "block" = "attestation";

/** The header the Worker sets from Cloudflare's country, replacing any a client sent. */
export const COUNTRY_HEADER = "x-grabit-country";

export const GEOBLOCK_MESSAGE = "This is not available in the United States or its territories. Basegate does not offer trading, test ETH or order transactions to visitors there. Prices, holdings and the NAV checks stay open to everyone.";
export const ATTESTATION_TEXT = "I am not a U.S. person and I am not in the United States.";

export type Eligibility = { status: "allowed" | "blocked" | "unknown"; country: string | null; canTransact: boolean; attestationRequired: boolean; message: string | null };

/** A two-letter country, upper case; null for none, "XX" (unknown) and "T1" (Tor). */
export function normalizeCountry(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const country = value.trim().toUpperCase();
  return /^[A-Z][A-Z0-9]$/.test(country) && country !== "XX" && country !== "T1" ? country : null;
}

/** Cloudflare's country for a request: `request.cf.country`, else the `CF-IPCountry` header. */
export function cloudflareCountry(request: Request): string | null {
  const cf = (request as Request & { cf?: { country?: unknown } }).cf;
  return normalizeCountry(cf?.country) ?? normalizeCountry(request.headers.get("CF-IPCountry"));
}

/** The country a route handler sees: the Worker's header, else Cloudflare's own. */
export function requestCountry(request: Request): string | null {
  return normalizeCountry(request.headers.get(COUNTRY_HEADER)) ?? cloudflareCountry(request);
}

export function eligibilityOf(country: string | null): Eligibility {
  if (country && BLOCKED_COUNTRIES.includes(country)) return { status: "blocked", country, canTransact: false, attestationRequired: false, message: GEOBLOCK_MESSAGE };
  if (!country) {
    const open = UNKNOWN_COUNTRY_POLICY === "attestation";
    return { status: "unknown", country: null, canTransact: open, attestationRequired: open, message: open ? null : GEOBLOCK_MESSAGE };
  }
  return { status: "allowed", country, canTransact: true, attestationRequired: true, message: null };
}

/** MCP tools that return transactions to sign. */
export const TRANSACTING_MCP_TOOLS: readonly string[] = ["prepare_mag7_order"];

/** POST paths that help a visitor transact: test ETH, a paymaster ticket or sponsorship, and the one-click buy quote a wallet signs from. */
export const TRANSACTING_PATHS: readonly string[] = ["/api/faucet", "/api/paymaster-ticket", "/api/one-click/quote"];

/**
 * Whether a request asks for something that helps a visitor transact: test ETH, gas sponsorship, a
 * one-click quote, or an MCP call to a tool that returns unsigned transactions. `body` is the
 * request's text, read only for POST /mcp.
 */
export function isTransactingRequest(method: string, pathname: string, body: string | null = null): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  const verb = method.toUpperCase();
  if (TRANSACTING_PATHS.includes(path) || path.startsWith("/api/paymaster/")) return verb === "POST";
  if (path === "/mcp" && verb === "POST") return mcpCallsTransactingTool(body);
  return false;
}

/** A JSON-RPC message or batch with a tools/call of a transacting tool. An unreadable body is left to the MCP server to refuse. */
export function mcpCallsTransactingTool(body: string | null): boolean {
  if (!body) return false;
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return false; }
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  return messages.some(message => {
    const call = message as { method?: unknown; params?: { name?: unknown } } | null;
    return call?.method === "tools/call" && typeof call.params?.name === "string" && TRANSACTING_MCP_TOOLS.includes(call.params.name);
  });
}

/** HTTP 451 Unavailable For Legal Reasons, with the plain message. */
export function geoblockedResponse(): Response {
  return new Response(JSON.stringify({ error: GEOBLOCK_MESSAGE, code: "region_unavailable" }), {
    status: 451,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", Vary: "CF-IPCountry" },
  });
}

/** The same check inside a route handler, with the country the Worker passed on. */
export const routeGeoblock = (request: Request) => geoblock(request, requestCountry(request));

/**
 * The Worker's check, before the request reaches the app: a 451 for a transacting request from a
 * blocked country, or from an unknown one when UNKNOWN_COUNTRY_POLICY is "block"; null otherwise.
 */
export async function geoblock(request: Request, country: string | null = cloudflareCountry(request)): Promise<Response | null> {
  if (eligibilityOf(country).canTransact) return null;
  const url = new URL(request.url);
  const body = request.method.toUpperCase() === "POST" && url.pathname.replace(/\/+$/, "") === "/mcp" ? await request.clone().text().catch(() => null) : null;
  return isTransactingRequest(request.method, url.pathname, body) ? geoblockedResponse() : null;
}

/**
 * This deployment's own origin, from the request: no site address is pinned, so links in examples
 * and metadata always name the host that served them. Off a request (a local build), localhost.
 */
export function siteOrigin(headers: { get(name: string): string | null }): string {
  const host = headers.get("x-forwarded-host") ?? headers.get("host") ?? "localhost:3000";
  const protocol = headers.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${protocol}://${host}`;
}

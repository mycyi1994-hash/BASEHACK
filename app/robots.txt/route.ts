import { siteOrigin } from "@/lib/site";

export const dynamic = "force-dynamic";

/** Every page and API may be crawled; the design preview is example data and is left out. */
export function GET(request: Request) {
  const origin = siteOrigin(request.headers);
  const body = ["User-agent: *", "Allow: /", "Disallow: /design-preview", "", `Sitemap: ${origin}/sitemap.xml`, ""].join("\n");
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}

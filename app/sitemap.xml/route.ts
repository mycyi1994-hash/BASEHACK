import { siteOrigin } from "@/lib/site";
import { PUBLIC_PAGES } from "@/lib/site-pages";

export const dynamic = "force-dynamic";

/** The public pages at this deployment's own origin. */
export function GET(request: Request) {
  const origin = siteOrigin(request.headers);
  const urls = PUBLIC_PAGES.map(path => `  <url><loc>${origin}${path}</loc></url>`).join("\n");
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
  return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}

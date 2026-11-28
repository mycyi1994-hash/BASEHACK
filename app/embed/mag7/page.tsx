import { headers } from "next/headers";
import { siteOrigin } from "@/lib/site";
import EmbedBadge from "../../product-ui/EmbedBadge";

export const metadata = { title: "MAG7 verified NAV · Ganymede", robots: { index: false } };

export default async function EmbedPage() {
  const requestHeaders = await headers();
  return <EmbedBadge site={siteOrigin(requestHeaders)} />;
}

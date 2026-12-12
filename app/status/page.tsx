import { engineEnv } from "@/lib/engine/api-helpers";
import { readStatus } from "@/lib/status";
import { StatusPage } from "../product-ui/Status";

export const dynamic = "force-dynamic";
export const metadata = { title: "Status · Basegate", description: "Whether Basegate is alive right now: the last NAV record, each pricing gate, the scheduled jobs and what is deployed.", alternates: { canonical: "/status" } };

/** Rendered from the server's own read; the page then reads GET /api/v1/status every 30 seconds. */
export default async function Page() {
  return <StatusPage initial={await readStatus(engineEnv())} />;
}

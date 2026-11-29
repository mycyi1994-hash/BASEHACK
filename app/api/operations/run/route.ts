import { engineEnv, jsonError, noStoreJson, operatorIdentity } from "@/lib/engine/api-helpers";
import { runMag7NavCycle } from "@/lib/engine/runner";

export const dynamic = "force-dynamic";

/** Runs one MAG7 NAV record attempt now, as the five-minute cron does. Operator only. */
export async function POST(request: Request) {
  const actor = await operatorIdentity(request);
  if (!actor) return noStoreJson({ error: "Operator authorization required" }, { status: 401 });
  try {
    const result = await runMag7NavCycle(engineEnv());
    if (!result) return noStoreJson({ actor, skipped: true, reason: "Another worker holds the NAV job's lease" }, { status: 409 });
    return noStoreJson({ actor, result });
  } catch (error) {
    return jsonError(error);
  }
}

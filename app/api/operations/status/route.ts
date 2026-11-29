import { engineEnv, jsonError, noStoreJson, operatorIdentity } from "@/lib/engine/api-helpers";
import { EngineRepository } from "@/lib/engine/repository";
import { STATE_LATEST, type LatestState } from "@/lib/stocks/cycle";

export const dynamic = "force-dynamic";

/** The latest MAG7 NAV attempt and the settlements sent to the relayer. Operator only. */
export async function GET(request: Request) {
  const actor = await operatorIdentity(request);
  if (!actor) return noStoreJson({ error: "Operator authorization required" }, { status: 401 });
  try {
    const repo = new EngineRepository(engineEnv().DB);
    const [latest, settlements] = await Promise.all([repo.getState(STATE_LATEST), repo.settlementStatus()]);
    const state = latest ? JSON.parse(latest.value) as LatestState : null;
    return noStoreJson({
      actor,
      latest: state ? { evaluatedAt: state.evaluatedAt, status: state.status, blockers: state.blockers, warnings: state.warnings, publication: state.publication } : null,
      settlements,
    });
  } catch (error) {
    return jsonError(error);
  }
}

import { engineEnv, jsonError, noStoreJson } from "@/lib/engine/api-helpers";
import { SettlementClient } from "@/lib/engine/settlement";
import { EngineRepository } from "@/lib/engine/repository";
import { STATE_LATEST } from "@/lib/stocks/cycle";

export const dynamic = "force-dynamic";

/** Whether the database answers and the settlement RPC is the expected chain; the time of the last NAV attempt. */
export async function GET() {
  const currentEnv = engineEnv();
  try {
    const [settlement, latest] = await Promise.all([
      new SettlementClient(currentEnv).health(),
      new EngineRepository(currentEnv.DB).getState(STATE_LATEST),
    ]);
    const lastNavAttemptAt = latest ? (JSON.parse(latest.value) as { evaluatedAt?: string }).evaluatedAt ?? null : null;
    const ready = settlement.connected;
    return noStoreJson({ ready, settlement, database: { connected: true, lastNavAttemptAt } }, { status: ready ? 200 : 503 });
  } catch (error) {
    return jsonError(error, 503);
  }
}

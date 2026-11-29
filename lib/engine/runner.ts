import { newId } from "./fixed";
import { SettlementClient } from "./settlement";
import { EngineRepository } from "./repository";
import { runStocksCycle, type StocksCycleResult } from "../stocks/cycle";
import type { EngineEnv } from "./types";

const LEASE_NAME = "portfolio-engine";
const LEASE_TTL_SECONDS = 240;

/**
 * The scheduled five-minute job, and the operator's on-demand run: one MAG7 NAV record attempt
 * (lib/stocks/cycle.ts) under the job lease, so two workers never price or publish at once.
 * Returns null when another worker holds the lease.
 */
export async function runMag7NavCycle(env: EngineEnv): Promise<StocksCycleResult | null> {
  const repo = new EngineRepository(env.DB);
  const owner = `${newId("cycle")}:scheduled`;
  if (!(await repo.acquireLease(LEASE_NAME, owner, LEASE_TTL_SECONDS))) return null;
  try {
    const settlement = new SettlementClient(env);
    return await runStocksCycle(env, repo, settlement, undefined, { renewLease: () => repo.acquireLease(LEASE_NAME, owner, LEASE_TTL_SECONDS) });
  } finally {
    await repo.releaseLease(LEASE_NAME, owner).catch(() => undefined);
  }
}

/** One line on what a NAV record attempt did, for its cron heartbeat (lib/engine/heartbeat.ts). */
export function navRecordOutcome(result: StocksCycleResult | null): string {
  if (!result) return "skipped: another run holds the job lease";
  if (result.navsPublished > 0) return `${result.navsPublished} NAV record${result.navsPublished === 1 ? "" : "s"} confirmed on Base Sepolia`;
  // The warning that says why nothing was recorded, ahead of warnings about something else.
  const why = result.warnings.find(warning => /not published|NAV publication|cooldown|lease lost/.test(warning)) ?? result.warnings[0];
  return why ? `no record: ${why}` : "no record";
}

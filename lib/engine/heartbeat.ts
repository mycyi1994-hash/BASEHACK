/**
 * Cron heartbeats: one small row per scheduled job in D1 `engine_state` (key `heartbeat:<job>`),
 * overwritten by each run with when it started and finished, whether it threw, and one line on what
 * it did. The status page reads them to say whether each cron is alive now (lib/status.ts). Written
 * only by the scheduled handler (worker/index.ts); a public request never writes.
 */
import { EngineRepository } from "./repository";
import type { EngineEnv } from "./types";

export const HEARTBEAT_PREFIX = "heartbeat:";

/**
 * The scheduled jobs, with the schedule each runs on (vite.config.ts `triggers.crons`; the tests
 * compare the two) and how often that is. `needsDeployment` jobs do nothing until their contracts
 * are pinned, and say so in their heartbeat.
 */
export const CRON_JOBS = [
  { job: "nav-record", cron: "*/5 * * * *", everyMs: 5 * 60_000, what: "The MAG7 NAV record attempt: feeds, gates, and the record sent to the settlement relayer." },
  { job: "market-activity", cron: "4-59/5 * * * *", everyMs: 5 * 60_000, what: "The market activity index and usage since launch, from the contracts' events on Base Sepolia." },
  { job: "pool-results", cron: "4-59/5 * * * *", everyMs: 5 * 60_000, what: "The pools' results for their liquidity providers." },
  { job: "pools-snapshot", cron: "* * * * *", everyMs: 60_000, what: "The snapshot of the pools that GET /api/v1/mag7/pools serves." },
  { job: "nav-snapshot", cron: "* * * * *", everyMs: 60_000, what: "The snapshot of the latest NAV record that GET /api/v1/mag7 serves." },
] as const;
export type CronJob = (typeof CRON_JOBS)[number]["job"];

export type Heartbeat = {
  job: CronJob;
  startedAt: string;
  finishedAt: string;
  /** False when the job threw. */
  ok: boolean;
  /** One line on what the run did, or why it failed; never a URL. */
  outcome: string;
};

/** A message safe for a public page: no URLs (an RPC or relayer URL can carry a key), one line, bounded. */
export function publicText(value: unknown, limit = 240): string {
  const text = value instanceof Error ? value.message : typeof value === "string" ? value : "unknown error";
  return text.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]").replace(/\s+/g, " ").trim().slice(0, limit) || "no details";
}

/**
 * Runs `run`, then stores the job's heartbeat with the line `run` returned, or with the error's text
 * when it threw (and throws it again, so the platform still records the failure). A heartbeat that
 * cannot be stored never fails the job.
 */
export async function withHeartbeat(env: Pick<EngineEnv, "DB">, job: CronJob, run: () => Promise<string>, now: () => number = Date.now): Promise<void> {
  const startedAt = new Date(now()).toISOString();
  let ok = true;
  let outcome: string;
  let thrown: unknown = null;
  try {
    outcome = publicText(await run());
  } catch (error) {
    ok = false;
    thrown = error ?? new Error("failed");
    outcome = publicText(error);
  }
  const beat: Heartbeat = { job, startedAt, finishedAt: new Date(now()).toISOString(), ok, outcome };
  try {
    await new EngineRepository(env.DB).setState(`${HEARTBEAT_PREFIX}${job}`, JSON.stringify(beat));
  } catch (error) {
    console.error(`Basegate heartbeat for ${job} could not be stored`, publicText(error));
  }
  if (thrown) throw thrown;
}

/** A stored heartbeat, or null when the row is absent or malformed. */
export function parseHeartbeat(raw: string | null | undefined, job: CronJob): Heartbeat | null {
  if (!raw) return null;
  try {
    const beat = JSON.parse(raw) as Partial<Heartbeat> | null;
    if (!beat || beat.job !== job || typeof beat.startedAt !== "string" || typeof beat.finishedAt !== "string" || typeof beat.ok !== "boolean" || typeof beat.outcome !== "string") return null;
    if (!Number.isFinite(Date.parse(beat.startedAt)) || !Number.isFinite(Date.parse(beat.finishedAt))) return null;
    return { job, startedAt: beat.startedAt, finishedAt: beat.finishedAt, ok: beat.ok, outcome: publicText(beat.outcome) };
  } catch {
    return null;
  }
}

/** Every job's last heartbeat, read in one pass; null for a job that has never run. */
export async function readHeartbeats(env: Pick<EngineEnv, "DB">): Promise<Record<CronJob, Heartbeat | null>> {
  const repo = new EngineRepository(env.DB);
  const entries = await Promise.all(CRON_JOBS.map(async ({ job }) => [job, parseHeartbeat((await repo.getState(`${HEARTBEAT_PREFIX}${job}`))?.value, job)] as const));
  return Object.fromEntries(entries) as Record<CronJob, Heartbeat | null>;
}

/**
 * The rehearsal's report, onchain/rehearsal/last-run.json: one part per rehearsal (`sepolia`, the
 * stack and the journey on a local chain; `mainnet`, the read-only set on a Base mainnet fork), each
 * written by its own script, so `npm run rehearse` runs both and either can be rerun alone.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const REHEARSAL_DIR = join(__dirname, "..", "rehearsal");
export const REPORT_PATH = join(REHEARSAL_DIR, "last-run.json");

export interface Check {
  step: string;
  ok: boolean;
  detail: string;
  ms: number;
}

/** The measured transactions of the last Sepolia rehearsal, for the deploy's pre-flight estimate. */
export function measuredSteps(): Record<string, { gasUsed?: string; inputBytes?: number }> {
  if (!existsSync(join(REHEARSAL_DIR, "base-sepolia.local.json"))) return {};
  const record = JSON.parse(readFileSync(join(REHEARSAL_DIR, "base-sepolia.local.json"), "utf8")) as { steps?: Record<string, { gasUsed?: string; inputBytes?: number }> };
  return record.steps ?? {};
}

export function writePart(part: "sepolia" | "mainnet", value: Record<string, unknown>) {
  mkdirSync(REHEARSAL_DIR, { recursive: true });
  const report = existsSync(REPORT_PATH) ? (JSON.parse(readFileSync(REPORT_PATH, "utf8")) as Record<string, unknown>) : {};
  report.about = "npm run rehearse in onchain/: the Base Sepolia stack and a user's journey on a local chain (sepolia), the Base mainnet read-only set on a fork (mainnet), and the live deploy script against a Base Sepolia fork (sepoliaFork). Nothing is broadcast.";
  report[part] = value;
  // The dress rehearsal on a Base Sepolia fork (scripts/dress-rehearsal.mjs) counts when it has run.
  const parts = ["sepolia", "mainnet", "sepoliaFork"].filter(name => report[name]);
  const status = (name: string) => (report[name] as { status?: string }).status;
  report.status = report.sepolia && report.mainnet && parts.every(name => status(name) === "passed") ? "passed" : parts.some(name => status(name) === "failed") ? "failed" : "partial";
  report.updatedAt = new Date().toISOString();
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
}

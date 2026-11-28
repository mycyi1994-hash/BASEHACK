"use client";

import { useEffect, useState } from "react";
import { formatUsdRounded } from "@/lib/nav-display";
import type { UsageSummary } from "@/lib/stocks/usage";

type Served = UsageSummary & { askGrabit?: { questions: number; since: string } };

const day = (iso: string | null) => iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "—";

/** Usage since launch from GET /api/v1/mag7/usage, with the team's and tests' wallets apart. */
export default function UsageFigures() {
  const [usage, setUsage] = useState<Served | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/mag7/usage", { signal: controller.signal })
      .then(response => response.ok ? response.json() as Promise<Served> : Promise.reject(new Error("unavailable")))
      .then(setUsage)
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  if (failed) return <p className="grb-caption">Usage could not be read just now. It is also at <a href="/api/v1/mag7/usage">/api/v1/mag7/usage</a>.</p>;
  if (!usage) return <p className="grb-caption" role="status">Reading usage…</p>;
  const figures: [string, string, string][] = [
    ["Wallets outside the team", usage.outside.wallets.toLocaleString("en-US"), `${usage.outside.activeLast7Days} active in the last 7 days`],
    ["Their actions on chain", usage.outside.actions.toLocaleString("en-US"), `${formatUsdRounded(usage.outside.volumeMicros)} in demo-dollar trades`],
    ["Team and test actions", usage.team.actions.toLocaleString("en-US"), `${usage.team.wallets} known wallets, load test included`],
    ["Questions to Ask Grabit", (usage.askGrabit?.questions ?? 0).toLocaleString("en-US"), `since ${day(usage.askGrabit ? `${usage.askGrabit.since}T00:00:00Z` : null)}`],
  ];
  return <><dl className="grb-usage">{figures.map(([label, value, note]) => <div key={label}><dt>{label}</dt><dd><strong>{value}</strong><small>{note}</small></dd></div>)}</dl>
    <p className="grb-caption">Every MAG7 fund, pool and lending event on Base Sepolia since {day(usage.since)}, read to block {usage.toBlock.toLocaleString("en-US")}. Wallets not on our list may still be our own earlier manual tests. The list and the rule are in <a href="/api/v1/mag7/usage">/api/v1/mag7/usage</a>.</p></>;
}

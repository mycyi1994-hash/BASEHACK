"use client";

import { useEffect, useState } from "react";
import { formatUsdMicros } from "@/lib/nav-display";
import { shortTime } from "@/lib/product-market";
import { NOT_DEPLOYED, NOT_DEPLOYED_MAINNET, isFundDeployed, mainnetDeployment } from "@/lib/deployment";
import { fetchWhenDeployed } from "./deployedFetch";
import { Icon } from "./Icons";

// "Usage since launch": on-chain use by wallets outside the team's, as GET /api/v1/mag7/usage counts
// it from the contracts' own events (Base Sepolia) and the index factory's views (Base mainnet).
// Nothing is shown that the API did not count; while nothing is deployed there is nothing to count.

type Part = { state: "live" | "stale" | "unavailable"; reason?: string };
export type UsageBody = {
  baseSepolia?: Part;
  since?: string | null;
  outside?: { wallets: number; activeLast7Days: number; actions: number; volumeMicros: string };
  callDesk?: Part & { wallets?: number; callsBought?: number; premiumsMicros?: string };
  putDesk?: Part & { wallets?: number; putsBought?: number; premiumsMicros?: string };
  indexes?: Part & { total?: number; creators?: number };
  distinctWallets?: number;
  error?: string;
};

/** Whether anything the usage API counts is deployed (lib/deployment.ts pins, compiled into the page). */
export const usageDeployed = () => isFundDeployed() || mainnetDeployment().indexFactory !== null;
export const USAGE_NOT_DEPLOYED = `${NOT_DEPLOYED}, and the index factory is ${NOT_DEPLOYED_MAINNET.replace(/^N/, "n")}: there is no on-chain use to count yet.`;

/** The usage API's answer, read now and every five minutes; `failed` carries the API's reason. */
export function useUsage(): { body: UsageBody | null; failed: string | null } {
  const [state, setState] = useState<{ body: UsageBody | null; failed: string | null }>({ body: null, failed: null });
  useEffect(() => {
    let alive = true;
    const load = () => fetchWhenDeployed(usageDeployed(), "/api/v1/mag7/usage", { cache: "no-store" })
      .then(async response => {
        const body = await response.json().catch(() => ({})) as UsageBody;
        if (!alive) return;
        setState(response.ok ? { body, failed: null } : { body: null, failed: body.error ?? "Usage could not be read just now." });
      })
      .catch(() => { if (alive) setState({ body: null, failed: "Usage could not be read just now." }); });
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 300_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);
  return state;
}

function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div><dt>{label}</dt><dd>{value}</dd>{note && <dd className="grb-launch-usage-note">{note}</dd>}</div>;
}

/** A compact block of on-chain use since launch, with its state: LIVE, STALE or UNAVAILABLE with the reason. */
export function UsageSinceLaunch({ compact = false }: { compact?: boolean }) {
  const deployed = usageDeployed();
  const { body, failed } = useUsage();
  const reason = !deployed ? USAGE_NOT_DEPLOYED : failed;
  const stale = body?.indexes?.state === "stale";
  const badge = reason ? "UNAVAILABLE" : !body ? "Loading…" : stale ? "STALE" : "LIVE";
  const sepolia = body?.baseSepolia?.state === "live" ? body.outside ?? null : null;
  return <section className={`grb-launch-usage${compact ? " is-compact" : ""}`} aria-labelledby="usage-title">
    <header className="grb-section-heading"><div><h2 id="usage-title">Usage since launch</h2><p>On-chain use by wallets outside the team’s, counted from the contracts on Base Sepolia and Base.</p></div><span className={`grb-badge${reason ? " is-muted" : ""}`}>{badge}</span></header>
    {reason ? <p className="grb-launch-usage-reason" role="status"><Icon name="info" size={16} /><span>{reason}</span></p>
      : body && <dl className="grb-launch-usage-figures">
        <Figure label="Wallets" value={String(body.distinctWallets ?? 0)} note="Distinct, both chains" />
        <Figure label="Actions on Base Sepolia" value={sepolia ? sepolia.actions.toLocaleString("en-US") : "—"} note={sepolia ? `${sepolia.activeLast7Days} wallets active in 7 days` : body.baseSepolia?.reason} />
        <Figure label="Demo-dollar volume" value={sepolia ? formatUsdMicros(sepolia.volumeMicros, 0) : "—"} note={sepolia ? "Orders and pool trades" : undefined} />
        <Figure label="Covered calls bought" value={body.callDesk?.state === "live" ? String(body.callDesk.callsBought ?? 0) : "—"} note={body.callDesk?.state === "live" ? `${body.callDesk.wallets ?? 0} wallets, ${formatUsdMicros(body.callDesk.premiumsMicros ?? "0", 2)} in premiums` : body.callDesk?.reason} />
        <Figure label="Cash-secured puts bought" value={body.putDesk?.state === "live" ? String(body.putDesk.putsBought ?? 0) : "—"} note={body.putDesk?.state === "live" ? `${body.putDesk.wallets ?? 0} wallets, ${formatUsdMicros(body.putDesk.premiumsMicros ?? "0", 2)} in premiums` : body.putDesk?.reason} />
        <Figure label="Indexes created on Base" value={body.indexes && body.indexes.state !== "unavailable" ? String(body.indexes.total ?? 0) : "—"} note={body.indexes && body.indexes.state !== "unavailable" ? `${body.indexes.creators ?? 0} creators` : body.indexes?.reason} />
      </dl>}
    <p className="grb-caption">{body?.since ? `Counting since ${shortTime(body.since)}. ` : ""}Demo dollars have no value. <a className="grb-inline-link" href="/api/v1/mag7/usage" target="_blank" rel="noreferrer">How it is counted<span className="grb-sr-only"> (opens in a new tab)</span></a></p>
  </section>;
}

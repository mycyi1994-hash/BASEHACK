"use client";

import { useEffect, useState } from "react";
import type { Composition } from "@/lib/xstocks/basket";
import { addressExplorerUrl } from "@/lib/xstocks/mainnet";
import { comparePrices, formatDifference, POOL_TOLERANCE, readPoolPrices, XSTOCK_POOLS, type PoolPrices } from "@/lib/xstocks/pool-prices";
import { formatUsdMicros } from "@/lib/nav-display";
import { shortTime } from "@/lib/product-market";
import { Icon } from "./Icons";

type Read = { key: string; pools: PoolPrices | null; error: string | null };
export type PoolCheckState = "waiting" | "loading" | "unavailable" | "matched" | "failed";

const LABEL: Record<PoolCheckState, string> = { waiting: "Waiting for the record", loading: "Reading the Base pools…", unavailable: "Pools unavailable", matched: "Prices agree", failed: "Prices disagree" };

/**
 * The second price source, checked by the browser: the recorded prices beside the Base mainnet
 * pools read directly from the public RPC, with the recorded units valued at the pool prices.
 * Shared by the visual flow and the detailed table, so both show the same read.
 */
export function usePoolCheck(composition: Composition | null) {
  const key = composition ? `${composition.asOf}:${composition.navPerShareMicros}` : "";
  const [read, setRead] = useState<Read | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    readPoolPrices()
      .then(pools => { if (!cancelled) setRead({ key, pools, error: null }); })
      .catch(reason => { if (!cancelled) setRead({ key, pools: null, error: reason instanceof Error ? reason.message : "The Base pools could not be read." }); });
    return () => { cancelled = true; };
  }, [key, attempt]);
  const current = read?.key === key ? read : null;
  const comparison = composition && current?.pools ? comparePrices(composition, current.pools) : null;
  const state: PoolCheckState = !composition ? "waiting" : !current ? "loading" : !comparison ? "unavailable" : comparison.agrees ? "matched" : "failed";
  return { state, comparison, pools: current?.pools ?? null, error: current?.error ?? null, retry: () => { setRead(null); setAttempt(value => value + 1); } };
}

export type PoolCheckResult = ReturnType<typeof usePoolCheck>;

export default function PoolCheck({ composition, detailed = false }: { composition: Composition | null; detailed?: boolean }) {
  const check = usePoolCheck(composition);
  return <PoolCheckDetails check={check} detailed={detailed} />;
}

/** Reuses the same RPC read as the visual explanation above it. */
export function PoolCheckDetails({ check, detailed = false }: { check: PoolCheckResult; detailed?: boolean }) {
  const { state, comparison, pools, error, retry } = check;
  const pool = (symbol: string) => XSTOCK_POOLS.find(entry => entry.symbol === symbol);
  const tolerance = `${POOL_TOLERANCE.navBps / 100}%`;
  const titleId = detailed ? "verify-pools-title" : "pools-title";
  return <section className="gmd-proof-history gmd-pool-check" id={detailed ? "verify-pools" : "proof-pools"} aria-labelledby={titleId}>
    <header className="gmd-section-heading"><div><h2 id={titleId}>A second price source</h2><p>The recorded NAV-feed prices beside the tokens’ trading pools on Base, read by your browser.</p></div><span className={`gmd-check-chip is-${state}`} aria-live="polite">{state === "matched" ? <Icon name="check" size={15} /> : <i aria-hidden="true" />}{LABEL[state]}</span></header>
    {comparison && <p className="gmd-pool-summary">The recorded holdings are worth <strong>{formatUsdMicros(comparison.poolNavMicros, 4)}</strong> per share at the pool prices, against the recorded NAV of <strong>{formatUsdMicros(comparison.recordedNavMicros, 4)}</strong>: <strong>{formatDifference(comparison.navDifferenceBps)}</strong>.</p>}
    {state === "unavailable" && <p className="gmd-pool-summary">{error ? "Your browser could not read the Base pools just now." : "This record’s holdings have no pinned Base pools to compare."} {error && <button className="gmd-text-button" onClick={retry}>Try again</button>}</p>}
    {comparison && <div className="gmd-data-table-scroll"><table className="gmd-table"><thead><tr><th>Token</th><th>Recorded</th><th>Pool now</th><th>Difference</th><th>Pool</th></tr></thead><tbody>{comparison.rows.map(row => { const entry = pool(row.symbol); return <tr key={row.symbol}><th scope="row">{row.symbol}</th><td>{formatUsdMicros(row.recordedMicros, 2)}</td><td>{formatUsdMicros(row.poolMicros, 2)}</td><td>{formatDifference(row.differenceBps)}</td><td>{entry ? <a className="gmd-inline-tx" href={addressExplorerUrl(entry.pool)} target="_blank" rel="noreferrer">{entry.stable.symbol}<Icon name="external" size={12} /><span className="gmd-sr-only"> pool on Basescan (opens in a new tab)</span></a> : "—"}</td></tr>; })}</tbody></table></div>}
    {detailed
      ? <p className="gmd-caption">{pools ? `Read at Base block ${pools.blockNumber.toLocaleString("en-US")}, ${shortTime(pools.blockTime)}. ` : ""}Each pool is the token’s deepest Aerodrome Slipstream pool against USDC, linked in the last column. Every read confirms the pool with its factory, checks it holds exactly the token and USDC and that both still have their decimals, and counts USDC as $1. The prices agree when the NAV at pool prices is within {tolerance} of the recorded NAV. The publisher runs the same comparison before each record and does not record a NAV more than {tolerance} from it; if the pools cannot be read, the record goes ahead with a warning. Pools trade around the clock, but records are taken only during the US session, while the feeds are live.</p>
      : <p className="gmd-caption">{pools ? `Read ${shortTime(pools.blockTime)}. ` : ""}Pool prices move with every trade, and outside US market hours the record keeps the feeds’ last prices while the pools keep trading, so larger differences are expected then. The prices agree when the NAV at pool prices is within {tolerance} of the recorded NAV, and the publisher refuses a NAV further than that unless the pools cannot be read.</p>}
  </section>;
}

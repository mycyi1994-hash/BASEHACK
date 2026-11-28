"use client";

import { useEffect, useState } from "react";
import type { Composition } from "@/lib/xstocks/basket";
import { CHAINLINK_FEEDS, compareChainlink, readChainlinkPrices, type ChainlinkPrices } from "@/lib/xstocks/chainlink-prices";
import { addressExplorerUrl } from "@/lib/xstocks/mainnet";
import { formatDifference } from "@/lib/xstocks/pool-prices";
import { formatUsdMicros } from "@/lib/nav-display";
import { shortTime } from "@/lib/product-market";
import { Icon } from "./Icons";
import type { PoolCheckState } from "./PoolCheck";

type Read = { key: string; prices: ChainlinkPrices | null; error: string | null };

const LABEL: Record<PoolCheckState, string> = { waiting: "Waiting for the record", loading: "Reading the feeds…", unavailable: "Feeds unavailable", matched: "Feeds agree", failed: "Feeds have moved" };

/**
 * The primary price, read again by the browser: the recorded prices beside Coinbase's Chainlink NAV
 * feeds on Base mainnet as they are now, read directly from the public RPC. A record matches them
 * until a feed moves; it informs and does not stop a record.
 */
export function useChainlinkCheck(composition: Composition | null) {
  const key = composition ? `${composition.asOf}:${composition.navPerShareMicros}` : "";
  const [read, setRead] = useState<Read | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    readChainlinkPrices()
      .then(prices => { if (!cancelled) setRead({ key, prices, error: null }); })
      .catch(reason => { if (!cancelled) setRead({ key, prices: null, error: reason instanceof Error ? reason.message : "The NAV feeds could not be read." }); });
    return () => { cancelled = true; };
  }, [key, attempt]);
  const current = read?.key === key ? read : null;
  const comparison = composition && current?.prices ? compareChainlink(composition, current.prices) : null;
  const state: PoolCheckState = !composition ? "waiting" : !current ? "loading" : !comparison ? "unavailable" : comparison.agrees ? "matched" : "failed";
  return { state, comparison, prices: current?.prices ?? null, error: current?.error ?? null, retry: () => { setRead(null); setAttempt(value => value + 1); } };
}

export type ChainlinkCheckResult = ReturnType<typeof useChainlinkCheck>;

export default function ChainlinkCheck({ composition, detailed = false }: { composition: Composition | null; detailed?: boolean }) {
  const check = useChainlinkCheck(composition);
  return <ChainlinkCheckDetails check={check} detailed={detailed} />;
}

export function ChainlinkCheckDetails({ check, detailed = false }: { check: ChainlinkCheckResult; detailed?: boolean }) {
  const { state, comparison, prices, error, retry } = check;
  const feed = (symbol: string) => CHAINLINK_FEEDS.find(entry => entry.symbol === symbol);
  const titleId = detailed ? "verify-chainlink-title" : "chainlink-title";
  return <section className="gmd-proof-history gmd-pool-check" id={detailed ? "verify-chainlink" : "proof-chainlink"} aria-labelledby={titleId}>
    <header className="gmd-section-heading"><div><h2 id={titleId}>The NAV feeds, read again</h2><p>The recorded prices beside Coinbase’s Chainlink NAV feeds on Base as they are now, read by your browser.</p></div><span className={`gmd-check-chip is-${state}`} aria-live="polite">{state === "matched" ? <Icon name="check" size={15} /> : <i aria-hidden="true" />}{LABEL[state]}</span></header>
    {comparison && <p className="gmd-pool-summary">The {comparison.rows.length} holdings, {(comparison.coveredWeightBps / 100).toFixed(1)}% of the NAV, are worth <strong>{formatUsdMicros(comparison.chainlinkMicros, 4)}</strong> per share at the feeds now, against <strong>{formatUsdMicros(comparison.recordedMicros, 4)}</strong> recorded: <strong>{formatDifference(comparison.differenceBps)}</strong>.{comparison.uncovered.length ? ` No pinned feed for ${comparison.uncovered.join(" or ")}.` : ""}</p>}
    {state === "unavailable" && <p className="gmd-pool-summary">{error ? "Your browser could not read the NAV feeds just now." : "This record’s holdings have no pinned NAV feeds to compare."} {error && <button className="gmd-text-button" onClick={retry}>Try again</button>}</p>}
    {comparison && <div className="gmd-data-table-scroll"><table className="gmd-table"><thead><tr><th>Token</th><th>Recorded</th><th>Feed now</th><th>Difference</th><th>Updated</th></tr></thead><tbody>{comparison.rows.map(row => { const entry = feed(row.symbol); return <tr key={row.symbol}><th scope="row">{row.symbol}</th><td>{formatUsdMicros(row.recordedMicros, 2)}</td><td>{formatUsdMicros(row.chainlinkMicros, 2)}</td><td>{formatDifference(row.differenceBps)}</td><td>{entry ? <a className="gmd-inline-tx" href={addressExplorerUrl(entry.feed)} target="_blank" rel="noreferrer">{shortTime(row.updatedAt)}<Icon name="external" size={12} /><span className="gmd-sr-only"> {entry.description} feed on Basescan (opens in a new tab)</span></a> : shortTime(row.updatedAt)}</td></tr>; })}</tbody></table></div>}
    {detailed
      ? <p className="gmd-caption">{prices ? `Read at Base block ${prices.blockNumber.toLocaleString("en-US")}, ${shortTime(prices.blockTime)}. ` : ""}Each feed is Coinbase’s Chainlink NAV feed for the token on Base mainnet, pinned by address and checked for its description and 8 decimals at every read. A feed publishes the share price times the token’s multiplier (reinvested dividends and corporate actions), so it is the token’s price as it stands. It updates when the price moves 0.5% or once a day during US market hours and holds its last value outside them; the publisher records only during the US session and refuses a feed silent for more than 24 hours and 15 minutes. A record taken from the feeds matches them until a feed moves; this comparison informs and does not stop a record.</p>
      : <p className="gmd-caption">{prices ? `Read ${shortTime(prices.blockTime)}. ` : ""}The recorded prices come from these {CHAINLINK_FEEDS.length} feeds; reading them again shows whether any has moved since the record. They update on a 0.5% move or once a day, in US market hours only.</p>}
  </section>;
}

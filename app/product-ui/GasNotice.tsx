"use client";

import { useState } from "react";
import { FUND_DEPLOYMENT, fundExplorer } from "@/lib/stocks/fund";
import { FAUCET_TERMS, formatTestEth } from "@/lib/faucet-terms";
import { Icon } from "./Icons";
import { useRegionBlocked } from "./Eligibility";

type Drip = { state: "sending" } | { state: "sent"; hash: string } | { state: "failed"; message: string };

/**
 * Shown while a wallet has almost no test ETH for network fees: one click sends it enough for about
 * a hundred transactions, once per wallet, and a Base Sepolia faucet stays a link away.
 */
export default function GasNotice({ address, gasWei, onFunded }: { address: string; gasWei: bigint; onFunded: () => void }) {
  const [drip, setDrip] = useState<Drip | null>(null);
  // The faucet is closed to the United States and its territories (lib/geoblock.ts).
  const blocked = useRegionBlocked();
  if (blocked) return null;
  if (gasWei >= FAUCET_TERMS.lowWei && drip?.state !== "sent") return null;
  async function ask() {
    setDrip({ state: "sending" });
    try {
      const response = await fetch("/api/faucet", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address }) });
      const body = await response.json().catch(() => ({})) as { hash?: string; error?: string };
      if (!response.ok || !body.hash) throw new Error(body.error ?? "Test ETH could not be sent just now.");
      setDrip({ state: "sent", hash: body.hash });
      // Base Sepolia confirms in a few seconds; then the balances are read again.
      setTimeout(onFunded, 6_000);
    } catch (error) {
      setDrip({ state: "failed", message: error instanceof Error ? error.message : "Test ETH could not be sent just now." });
    }
  }
  if (drip?.state === "sent") return <p className="grb-wallet-gas is-done" role="status"><Icon name="check" size={16} /><span>{formatTestEth(FAUCET_TERMS.dripWei)} is on its way for network fees. <a href={fundExplorer.tx(drip.hash)} target="_blank" rel="noreferrer">View transaction<span className="grb-sr-only"> (opens in a new tab)</span></a></span></p>;
  return <div className="grb-wallet-gas bg-gas" role="status">
    <span className="grb-sr-only">{gasWei === 0n ? "You need test ETH to pay network fees." : "Your test ETH for network fees is running low."}</span>
    <button type="button" className="bg-ord-chip" disabled={drip?.state === "sending"} onClick={() => void ask()}>{drip?.state === "sending" ? "Sending…" : "+ Test ETH"}<span className="grb-sr-only"> for network fees</span></button>
    <a className="bg-gas-faucet" href={FUND_DEPLOYMENT.faucetUrl} target="_blank" rel="noreferrer" title="Base Sepolia faucet"><Icon name="external" size={12} /><span className="grb-sr-only">Base Sepolia faucet (opens in a new tab)</span></a>
    {drip?.state === "failed" && <p className="grb-inline-error" role="alert">{drip.message}</p>}
  </div>;
}

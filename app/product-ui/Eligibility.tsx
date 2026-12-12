"use client";

import { useState, type ReactNode } from "react";
import { ATTESTATION_TEXT, GEOBLOCK_MESSAGE } from "@/lib/geoblock";
import { useClientConfig, useTransactState } from "./ClientConfig";
import { Icon } from "./Icons";

/** True when the server says this visitor is in the United States or its territories. */
export function useRegionBlocked(): boolean {
  return useClientConfig().eligibility?.canTransact === false;
}

/** Shown in place of a transacting control for a visitor the geoblock closes it to. */
export function RegionNotice() {
  const { eligibility } = useClientConfig();
  return <div className="grb-data-notice grb-region-notice" role="status"><Icon name="info" /><span>{eligibility?.message ?? GEOBLOCK_MESSAGE}</span></div>;
}

/**
 * Between a connected wallet and its first transaction: the region notice for a blocked visitor, the
 * one-time attestation, or nothing once the wallet may transact.
 */
export function TransactGate({ address, children = null }: { address: string; children?: ReactNode }) {
  const state = useTransactState(address);
  const { attest } = useClientConfig();
  const [checked, setChecked] = useState(false);
  if (state === "blocked") return <RegionNotice />;
  if (state === "checking") return <p className="grb-caption" role="status">Checking that transactions are available here…</p>;
  if (state === "attest") return <div className="grb-wallet-gate grb-attestation">
    <p>Before this wallet’s first transaction here, please confirm:</p>
    <label className="grb-attestation-check"><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} /><span>{ATTESTATION_TEXT}</span></label>
    <button type="button" className="grb-button" disabled={!checked} onClick={() => attest(address)}>Continue</button>
    <p className="grb-caption">Remembered in this browser for this wallet. Basegate is not available to U.S. persons or in the United States and its territories.</p>
  </div>;
  return <>{children}</>;
}

"use client";

"use client";

import { WalletInvest } from "./WalletInvest";
import { RegionNotice, useRegionBlocked } from "./Eligibility";
import { NotDeployedNotice } from "./NotDeployed";
import { isDeployed, isFundDeployed } from "@/lib/deployment";

/**
 * The MAG7 order panel. Orders go from the visitor's own wallet and are recorded on Base Sepolia,
 * paid in the demo dollars (dUSD) the wallet claims there; nothing is held for a visitor anywhere else.
 */
export function InvestPanel() {
  // In the United States and its territories the order panel is a notice (lib/geoblock.ts).
  const blocked = useRegionBlocked();
  if (blocked) return <aside className="grb-order-panel" aria-labelledby="invest-title"><h2 id="invest-title">Invest</h2><RegionNotice /></aside>;
  if (!isFundDeployed() || !isDeployed("pool")) return <aside className="grb-order-panel" aria-labelledby="invest-title"><h2 id="invest-title">Invest</h2><NotDeployedNotice what="The MAG7 fund" /></aside>;
  return <aside className="grb-order-panel" aria-labelledby="invest-title"><WalletInvest /></aside>;
}

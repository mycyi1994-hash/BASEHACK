"use client";

import { WalletInvest } from "./WalletInvest";
import { NotDeployedNotice } from "./NotDeployed";
import { isDeployed, isFundDeployed } from "@/lib/deployment";

/**
 * The USTX order panel. Orders go from the visitor's own wallet and are recorded on Base Sepolia,
 * paid in the demo dollars (dUSD) the wallet claims there; nothing is held for a visitor anywhere else.
 */
export function InvestPanel() {
  if (!isFundDeployed() || !isDeployed("pool")) return <aside className="gmd-order-panel" aria-labelledby="invest-title"><h2 id="invest-title">Invest</h2><NotDeployedNotice what="The USTX fund" /></aside>;
  return <aside className="gmd-order-panel" aria-labelledby="invest-title"><WalletInvest /></aside>;
}

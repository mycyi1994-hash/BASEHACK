import type { ReactNode } from "react";

/** Marks figures that come from the price source. Text only, no logo. */
export function PriceSource({ children = "Prices from Coinbase Chainlink NAV feeds on Base" }: { children?: ReactNode }) {
  return <span className="grb-source-tag"><span className="grb-source-tag-dot" aria-hidden="true" />{children}</span>;
}

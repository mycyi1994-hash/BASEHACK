import type { ReactNode } from "react";

/** Marks figures that come from the price source. Text only, no logo. */
export function OkxSource({ children = "Prices from Coinbase Chainlink NAV feeds on Base" }: { children?: ReactNode }) {
  return <span className="gmd-okx-source"><span className="gmd-okx-dot" aria-hidden="true" />{children}</span>;
}

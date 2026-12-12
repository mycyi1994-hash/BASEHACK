import { ProductShell } from "../product-ui/ProductShell";
import { PoolsScreen } from "../product-ui/Pools";
import { NotDeployedScreen } from "../product-ui/NotDeployed";
import { ClosedMarketRule } from "../product-ui/PoolSession";
import { arePoolsDeployed } from "@/lib/stocks/pools-api";
export const metadata = { title: "Pools · Basegate", description: "MAG7 / dUSD pools on Base Sepolia whose Uniswap v4 hooks keep swaps near the NAV and raise the fee while the market is closed and the NAV ages.", alternates: { canonical: "/pools" } };
export default function PoolsPage() {
  // Before the pools are deployed: that state, and the rule their two Uniswap v4 pools follow while the US market is closed.
  return <ProductShell section="pools">{arePoolsDeployed() ? <PoolsScreen /> : <>
    <NotDeployedScreen title="Pools" intro="Provide liquidity to MAG7 with demo dollars; providers receive a share of the fee on every trade." what="The MAG7/dUSD pools" />
    <ClosedMarketRule />
  </>}</ProductShell>;
}

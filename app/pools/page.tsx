import { ProductShell } from "../product-ui/ProductShell";
import { PoolsScreen } from "../product-ui/Pools";
import { NotDeployedScreen } from "../product-ui/NotDeployed";
import { arePoolsDeployed } from "@/lib/xstocks/pools-api";
export const metadata = { title: "Pools · Ganymede" };
export default function PoolsPage() {
  return <ProductShell section="pools">{arePoolsDeployed() ? <PoolsScreen /> : <NotDeployedScreen title="Pools" intro="Provide liquidity to USTX and earn a fee on every trade." what="The USTX/dUSD pools" />}</ProductShell>;
}

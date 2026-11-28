import { ProductShell } from "../product-ui/ProductShell";
import { PoolsScreen } from "../product-ui/Pools";
import { NotDeployedScreen } from "../product-ui/NotDeployed";
import { arePoolsDeployed } from "@/lib/stocks/pools-api";
export const metadata = { title: "Pools · Ganymede" };
export default function PoolsPage() {
  return <ProductShell section="pools">{arePoolsDeployed() ? <PoolsScreen /> : <NotDeployedScreen title="Pools" intro="Provide liquidity to MAG7 and earn a fee on every trade." what="The MAG7/dUSD pools" />}</ProductShell>;
}

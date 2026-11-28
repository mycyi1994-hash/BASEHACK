import { ProductShell } from "../product-ui/ProductShell";
import { BorrowScreen } from "../product-ui/Lending";
import { NotDeployedScreen } from "../product-ui/NotDeployed";
import { isDeployed, isFundDeployed } from "@/lib/deployment";
export const metadata = { title: "Borrow · Ganymede" };
export default function BorrowPage() {
  return <ProductShell section="borrow">{isFundDeployed() && isDeployed("lending") ? <BorrowScreen /> : <NotDeployedScreen title="Borrow" intro="Post USTX as collateral and borrow demo dollars, or lend them and earn what borrowers pay." what="The USTX lending market" />}</ProductShell>;
}

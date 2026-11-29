import { ProductShell } from "../product-ui/ProductShell";
import { BorrowScreen } from "../product-ui/Lending";
import { NotDeployedScreen } from "../product-ui/NotDeployed";
import { isDeployed, isFundDeployed } from "@/lib/deployment";
export const metadata = { title: "Borrow · Grabit" };
export default function BorrowPage() {
  return <ProductShell section="borrow">{isFundDeployed() && isDeployed("lending") ? <BorrowScreen /> : <NotDeployedScreen title="Borrow" intro="Post MAG7 as collateral and borrow demo dollars, or lend them and receive the interest borrowers pay, in demo dollars." what="The MAG7 lending market" />}</ProductShell>;
}

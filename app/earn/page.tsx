import { ProductShell } from "../product-ui/ProductShell";
import { EarnScreen } from "../product-ui/Earn";
export const metadata = { title: "Earn · Basegate", description: "Covered calls, cash-secured puts, two MAG7 pools and a lending market on Base Sepolia, each drawn as what it pays. Demo funds with no value.", alternates: { canonical: "/earn" } };
export default function EarnPage() {
  return <ProductShell section="earn"><EarnScreen /></ProductShell>;
}

import { ProductShell } from "../product-ui/ProductShell";
import { CoveredCallsScreen } from "../product-ui/CoveredCalls";
import { isCallDeskDeployed } from "@/lib/calls/api";
export const metadata = { title: "Covered calls · Grabit" };
export default function CoveredCallsPage() {
  return <ProductShell section="calls"><CoveredCallsScreen deployed={isCallDeskDeployed()} /></ProductShell>;
}

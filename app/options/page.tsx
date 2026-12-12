import { ProductShell } from "../product-ui/ProductShell";
import { OptionsScreen } from "../product-ui/Options";
import { isCallDeskDeployed } from "@/lib/calls/api";
import { isPutDeskDeployed } from "@/lib/puts/api";
export const metadata = { title: "Options: covered calls · Basegate", description: "Weekly covered calls on MAG7, priced on chain with Black–Scholes from the recorded NAV and settled at the next US session. Demo funds with no value.", alternates: { canonical: "/options" } };
export default function OptionsCallsPage() {
  return <ProductShell section="options"><OptionsScreen tab="calls" callsDeployed={isCallDeskDeployed()} putsDeployed={isPutDeskDeployed()} /></ProductShell>;
}

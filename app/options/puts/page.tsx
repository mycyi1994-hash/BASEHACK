import { ProductShell } from "../../product-ui/ProductShell";
import { OptionsScreen } from "../../product-ui/Options";
import { isCallDeskDeployed } from "@/lib/calls/api";
import { isPutDeskDeployed } from "@/lib/puts/api";
export const metadata = { title: "Options: cash-secured puts · Basegate", description: "Weekly cash-secured puts on MAG7, collateralised in demo dollars, priced on chain from the recorded NAV and settled at the next US session.", alternates: { canonical: "/options/puts" } };
export default function OptionsPutsPage() {
  return <ProductShell section="options"><OptionsScreen tab="puts" callsDeployed={isCallDeskDeployed()} putsDeployed={isPutDeskDeployed()} /></ProductShell>;
}

import { ProductShell } from "../../product-ui/ProductShell";
import { OptionsScreen } from "../../product-ui/Options";
import { isCallDeskDeployed } from "@/lib/calls/api";
import { isPutDeskDeployed } from "@/lib/puts/api";
export const metadata = { title: "Options: cash-secured puts · Grabit" };
export default function OptionsPutsPage() {
  return <ProductShell section="options"><OptionsScreen tab="puts" callsDeployed={isCallDeskDeployed()} putsDeployed={isPutDeskDeployed()} /></ProductShell>;
}

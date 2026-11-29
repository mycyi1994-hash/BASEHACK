import { ProductShell } from "../product-ui/ProductShell";
import { OptionsScreen } from "../product-ui/Options";
import { isCallDeskDeployed } from "@/lib/calls/api";
import { isPutDeskDeployed } from "@/lib/puts/api";
export const metadata = { title: "Options: covered calls · Grabit" };
export default function OptionsCallsPage() {
  return <ProductShell section="options"><OptionsScreen tab="calls" callsDeployed={isCallDeskDeployed()} putsDeployed={isPutDeskDeployed()} /></ProductShell>;
}

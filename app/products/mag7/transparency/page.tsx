import { ProductShell } from "../../../product-ui/ProductShell";
import Transparency from "../../../product-ui/Transparency";
export const metadata = { title: "MAG7 transparency · Basegate", description: "Check MAG7’s NAV yourself: every record on Base Sepolia and each price recomputed from the Coinbase feeds in your browser.", alternates: { canonical: "/products/mag7/transparency" } };
export default function TransparencyPage() { return <ProductShell section="verify"><Transparency /></ProductShell>; }

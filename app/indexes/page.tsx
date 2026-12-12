import { ProductShell } from "../product-ui/ProductShell";
import { IndexesScreen } from "../product-ui/Indexes";
export const metadata = { title: "Indexes · Basegate", description: "Build your own index of Coinbase tokenized stocks on Base and get an on-chain, Chainlink-compatible price for it.", alternates: { canonical: "/indexes" } };
export default function IndexesPage() { return <ProductShell section="indexes"><IndexesScreen /></ProductShell>; }

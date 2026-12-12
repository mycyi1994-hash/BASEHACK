import { ProductShell } from "../../product-ui/ProductShell";
import { ProductScreen } from "../../product-ui/ProductScreens";
export const metadata = { title: "Magnificent 7 Basket · Basegate", description: "MAG7, a demo basket of Apple, Microsoft, NVIDIA, Amazon, Meta, Tesla and Alphabet on Base Sepolia: its NAV from Coinbase’s Chainlink feeds, recorded on chain, and how to invest with demo dollars.", alternates: { canonical: "/products/mag7" } };
export default function Mag7Page() { return <ProductShell section="mag7"><ProductScreen /></ProductShell>; }

import { ProductShell } from "../product-ui/ProductShell";
import { StartScreen } from "../product-ui/Start";
export const metadata = { title: "Try it in 3 minutes · Basegate", description: "Programmable stock markets on Base, built to stay correct when the oracle sleeps, in six steps, each checked live: the MAG7 NAV and its feeds, a wallet on Base Sepolia, test ETH and demo dollars, investing, verifying, and one programmable piece.", alternates: { canonical: "/start" } };
export default function StartPage() { return <ProductShell section="start"><StartScreen /></ProductShell>; }

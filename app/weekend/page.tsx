import { ProductShell } from "../product-ui/ProductShell";
import { WeekendScreen } from "../product-ui/Weekend";
export const metadata = { title: "What happens when the market closes · Basegate", description: "One recorded weekend on Base, Friday 27 to Monday 30 November 2026: what Coinbase’s NAV feeds said, what the pools said, and what each Basegate primitive does about the difference, with a live reading of the same state now.", alternates: { canonical: "/weekend" } };
export default function WeekendPage() { return <ProductShell section="weekend"><WeekendScreen /></ProductShell>; }

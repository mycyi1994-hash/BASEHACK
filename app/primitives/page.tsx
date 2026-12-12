import { ProductShell } from "../product-ui/ProductShell";
import { PrimitivesScreen } from "../product-ui/Primitives";
export const metadata = { title: "Primitives · Basegate", description: "The contracts and rules Basegate built for the hours Coinbase’s NAV feeds are frozen: the session guard, the basket NAV feed, weekend-aware pools, session-settled options, the publisher’s gates and the index factory, each with its state, source and tests.", alternates: { canonical: "/primitives" } };
export default function PrimitivesPage() { return <ProductShell section="primitives"><PrimitivesScreen /></ProductShell>; }

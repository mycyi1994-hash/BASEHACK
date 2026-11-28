import { ProductShell } from "../../product-ui/ProductShell";
import { IndexDetailScreen } from "../../product-ui/Indexes";
export const metadata = { title: "Index · Grabit" };
export default async function IndexPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  return <ProductShell section="indexes"><IndexDetailScreen address={address} /></ProductShell>;
}

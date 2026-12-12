import { ProductShell } from "../product-ui/ProductShell";
import WalletPortfolio from "../product-ui/WalletPortfolio";
export const metadata = { title: "Portfolio · Basegate", description: "Your MAG7, demo dollars and options positions on Base Sepolia, and the real Coinbase tokenized stocks your wallet holds on Base, read only.", alternates: { canonical: "/portfolio" } };
export default function PortfolioPage() { return <ProductShell section="portfolio"><WalletPortfolio /></ProductShell>; }

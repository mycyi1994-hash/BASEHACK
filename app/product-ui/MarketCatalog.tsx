"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { NOT_DEPLOYED, NOT_DEPLOYED_MAINNET, deployment, isFundDeployed, mainnetDeployment } from "@/lib/deployment";
import { isCallDeskDeployed } from "@/lib/calls/api";
import { isPutDeskDeployed } from "@/lib/puts/api";
import { Icon } from "./Icons";

// Markets, as in Ganymede: the categories filter the products on this page, each a card with its
// chain, what it is, and its state from the pinned deployments (lib/deployment.ts), never a figure
// that was not read. The MAG7 market below shows under "All" and "Baskets".

export const MARKET_CATEGORIES = [
  { id: "all", label: "All" },
  { id: "baskets", label: "Baskets" },
  { id: "options", label: "Options" },
  { id: "indexes", label: "Indexes" },
  { id: "pools", label: "Pools" },
  { id: "lending", label: "Lending" },
] as const;
export type MarketCategory = (typeof MARKET_CATEGORIES)[number]["id"];

type Product = { id: string; category: Exclude<MarketCategory, "all">; name: string; chain: string; line: string; href: string; live: boolean; state: string };

/** Every product on Basegate, with its state now. */
export function marketProducts(): Product[] {
  const sepolia = deployment();
  const { indexFactory, morphoMarket } = mainnetDeployment();
  const fund = isFundDeployed();
  const calls = isCallDeskDeployed();
  const puts = isPutDeskDeployed();
  return [
    { id: "mag7", category: "baskets", name: "Magnificent 7 Basket (MAG7)", chain: "Base Sepolia · demo fund", line: "Seven Coinbase tokenized stocks in equal weight, priced from their NAV feeds and recorded on chain.", href: "/products/mag7", live: fund, state: fund ? "Live" : `GrabitBasketFund: ${NOT_DEPLOYED}` },
    { id: "calls", category: "options", name: "Covered calls on MAG7", chain: "Base Sepolia · weekly", line: "Deposit MAG7 for a week and receive the premium of a call priced on chain with Black–Scholes, or buy the call.", href: "/options", live: calls, state: calls ? "Live" : `GrabitCallDesk: ${NOT_DEPLOYED}` },
    { id: "puts", category: "options", name: "Cash-secured puts on MAG7", chain: "Base Sepolia · weekly", line: "Deposit demo dollars for a week and receive the premium of a put, or buy it to cover a fall in MAG7.", href: "/options/puts", live: puts, state: puts ? "Live" : `GrabitPutDesk: ${NOT_DEPLOYED}` },
    { id: "indexes", category: "indexes", name: "Your own stock index", chain: "Base mainnet · read only", line: "Pick up to ten Coinbase tokenized stocks and weights; the index is priced on chain as its own Chainlink feed.", href: "/indexes", live: Boolean(indexFactory), state: indexFactory ? "Live" : `Preview in your browser. Index factory: ${NOT_DEPLOYED_MAINNET}` },
    { id: "v4-pool", category: "pools", name: "Weekend-aware Uniswap v4 pool", chain: "Base Sepolia · MAG7 / dUSD", line: "Swaps stay within 5% of the NAV, and the fee rises while the market is closed and the NAV ages.", href: "/pools", live: Boolean(sepolia.v4Pool), state: sepolia.v4Pool ? "Live" : `Uniswap v4 hook: ${NOT_DEPLOYED}` },
    { id: "range-pool", category: "pools", name: "Range pool of providers’ own bins", chain: "Base Sepolia · MAG7 / dUSD", line: "Liquidity providers place their own price bins; a hook keeps every swap inside the NAV band.", href: "/pools", live: Boolean(sepolia.rangePool), state: sepolia.rangePool ? "Live" : `Range hook: ${NOT_DEPLOYED}` },
    ...(morphoMarket ? [{ id: "morpho", category: "lending" as const, name: "Morpho Blue: borrow against NVDAc", chain: "Base mainnet · Morpho Blue", line: "A permissionless Morpho market priced through Basegate’s session guard: borrowing and liquidations wait while the US session is closed. Basegate is not affiliated with Morpho.", href: `https://app.morpho.org/base/market/${morphoMarket}`, live: true, state: "Live" }] : []),
    { id: "borrow", category: "lending", name: "Borrow against MAG7", chain: "Base Sepolia · demo dollars", line: "Borrow demo dollars against MAG7 at the recorded NAV; new loans stop while the NAV is too old.", href: "/borrow", live: Boolean(sepolia.lending), state: sepolia.lending ? "Live" : `GrabitLendingMarket: ${NOT_DEPLOYED}` },
  ];
}

/** The category tabs and the product cards they filter; `children` (the MAG7 market) shows under All and Baskets. */
export function MarketCatalog({ children }: { children?: React.ReactNode }) {
  const [category, setCategory] = useState<MarketCategory>("all");
  // The category is in the address (?category=options), so a filtered view can be shared and the
  // back button returns to the previous one. The server renders All; the address applies on load.
  useEffect(() => {
    const fromAddress = () => {
      const value = new URLSearchParams(window.location.search).get("category");
      setCategory(MARKET_CATEGORIES.some(item => item.id === value) ? value as MarketCategory : "all");
    };
    fromAddress();
    window.addEventListener("popstate", fromAddress);
    return () => window.removeEventListener("popstate", fromAddress);
  }, []);
  const choose = (next: MarketCategory) => {
    if (next === category) return;
    setCategory(next);
    const url = new URL(window.location.href);
    if (next === "all") url.searchParams.delete("category"); else url.searchParams.set("category", next);
    window.history.pushState(null, "", url);
  };
  const products = marketProducts().filter(product => category === "all" || product.category === category);
  return <>
    <nav className="grb-categories" aria-label="Product categories">
      {MARKET_CATEGORIES.map(item => <button key={item.id} type="button" aria-pressed={item.id === category} aria-controls="market-products" onClick={() => choose(item.id)}>{item.label}</button>)}
      <Link prefetch={false} href="/weekend">When the market closes</Link>
    </nav>
    <section id="market-products" className="grb-product-list" aria-label={`Products: ${MARKET_CATEGORIES.find(item => item.id === category)?.label}`} aria-live="polite">
      {products.map(product => <Link prefetch={false} key={product.id} className="grb-product-card" href={product.href} data-category={product.category} {...(product.href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}>
        <span className="grb-product-card-chain">{product.chain}</span>
        <b>{product.name}</b>
        <span>{product.line}</span>
        {product.live ? <span className="grb-badge">Live</span> : <><span className="grb-badge is-muted">{product.id === "indexes" ? "Preview" : "Not deployed"}</span><small>{product.state}</small></>}
        <Icon name="arrow" size={16} />
      </Link>)}
    </section>
    {(category === "all" || category === "baskets") && children}
  </>;
}

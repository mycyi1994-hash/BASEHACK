"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BrandMark } from "../DesignElements";
import { Icon, type IconName } from "./Icons";
import { AskGuide, AskProvider } from "./AskGrabit";
import { MarketProvider } from "./MarketProvider";
import { WalletAccountProvider, useWalletAccount } from "./WalletAccount";
import { NavDelayNotice } from "./NavDelay";

export type ProductSection = "markets" | "pools" | "borrow" | "verify" | "portfolio" | "activity";
export type DesignScreen = "markets" | "product" | "order" | "portfolio" | "holding" | "activity" | "transaction";
export function designLink(screen: DesignScreen, scenario?: string) { return `/design-preview?screen=${screen}${scenario ? `&scenario=${scenario}` : ""}`; }

function AccountControl() {
  const router = useRouter();
  const { address, source, busy, message, connect, watch, clearWatch } = useWalletAccount();
  const [input, setInput] = useState("");
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => { if (details.current && !details.current.contains(event.target as Node)) details.current.open = false; };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  return <details ref={details} className="gmd-account" onKeyDown={event => { if (event.key === "Escape" && details.current?.open) { details.current.open = false; details.current.querySelector("summary")?.focus(); } }}>
    <summary><Icon name="wallet" size={17} /><span>{address ? address.slice(0, 6) + "…" + address.slice(-4) : "Connect wallet"}</span></summary>
    <div className="gmd-account-popover"><strong>{address ? source === "watch" ? "Viewing a public address" : "Connected wallet" : "Your wallet"}</strong>
      <p>{address || "Connect to read your testnet share records. No signature or transaction is requested."}</p>
      {(!address || source === "watch") && <button className="gmd-button" disabled={busy} onClick={() => void connect()}>{busy ? "Connecting…" : "Connect browser wallet"}</button>}
      <form className="gmd-watch-form" onSubmit={event => { event.preventDefault(); if (watch(input)) { if (details.current) details.current.open = false; router.push("/portfolio"); } }}><label htmlFor="public-ledger-address">View a public address</label><input id="public-ledger-address" value={input} onChange={event => setInput(event.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" /><button className="gmd-small-button" type="submit">View records</button></form>
      {source === "watch" && address && <button className="gmd-inline-link" onClick={() => { clearWatch(); setInput(""); if (details.current) details.current.open = false; }}>Stop viewing address</button>}
      <p role="status">{message}</p><p className="gmd-caption">Read-only public records on Base Sepolia. No deposits or withdrawals.</p>
    </div>
  </details>;
}

/** The wallet button in the header: connects the browser’s wallet; once connected, opens the portfolio. */
function HeaderWallet() {
  const { address, busy, connect } = useWalletAccount();
  const [help, setHelp] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!help) return;
    const close = (event: PointerEvent) => { if (box.current && !box.current.contains(event.target as Node)) setHelp(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setHelp(false); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", escape); };
  }, [help]);
  if (address) return <Link prefetch={false} href="/portfolio" className="gmd-wallet-chip"><i aria-hidden="true" />{address.slice(0, 6)}…{address.slice(-4)}</Link>;
  return <div className="gmd-wallet-connect-box" ref={box}>
    <button type="button" className="gmd-wallet-connect" disabled={busy} aria-expanded={help} onClick={() => {
      // Without an injected wallet, say here how to get one rather than leaving the page.
      if (!window.ethereum) { setHelp(value => !value); return; }
      void connect();
    }}><Icon name="wallet" size={17} />{busy ? "Connecting…" : "Connect wallet"}</button>
    {help && <div className="gmd-wallet-help" role="dialog" aria-label="Connect a wallet">
      <p>No wallet was found in this browser. On a phone, open this page in your wallet app’s browser; on a computer, add a wallet extension.</p>
      <a className="gmd-button" href="https://ethereum.org/en/wallets/find-wallet/" target="_blank" rel="noreferrer">Find a wallet <Icon name="external" size={16} /><span className="gmd-sr-only"> (opens in a new tab)</span></a>
      <Link prefetch={false} className="gmd-inline-link" href="/portfolio#wallet" onClick={() => setHelp(false)}>View a public address instead</Link>
    </div>}
  </div>;
}

export function ProductHeader({ section = "markets", preview }: { section?: ProductSection | null; preview?: DesignScreen }) {
  const links = [{ section: "markets", label: "Markets", href: "/", icon: "market" }, { section: "pools", label: "Pools", href: "/pools", icon: "pool" }, { section: "borrow", label: "Borrow", href: "/borrow", icon: "coins" }, { section: "portfolio", label: "Portfolio", href: "/portfolio", icon: "portfolio" }, { section: "verify", label: "Transparency", href: "/products/mag7/transparency", icon: "check" }] as const;
  // The header address control only serves the separate test share ledger page.
  const ledger = section === "activity";
  return <header className="gmd-header">{!preview && <p className="gmd-testnet-bar">You are on Base Sepolia. Balances are demo funds with no real value.</p>}<div className="gmd-header-inner"><Link href={preview ? designLink("markets") : "/"} prefetch={false} className="gmd-brand" aria-label="Ganymede markets"><BrandMark /><span>Ganymede</span></Link><nav className="gmd-navigation" aria-label="Primary navigation">{links.map(link => <Link prefetch={false} key={link.section} href={preview && (link.section === "markets" || link.section === "portfolio") ? designLink(link.section) : link.href} aria-current={section === link.section ? "page" : undefined}><Icon name={link.icon} size={18} /><span>{link.label}</span></Link>)}</nav><div className="gmd-header-end">{preview ? <span className="gmd-example-account"><Icon name="wallet" size={17} />Example account</span> : ledger ? <><span className="gmd-environment"><i />Testnet ledger</span><AccountControl /></> : <><span className="gmd-network"><i aria-hidden="true" />Base Sepolia</span><HeaderWallet /></>}</div></div></header>;
}

const SIDEBAR: { label: string; links: { href: string; label: string; icon: IconName }[] }[] = [
  { label: "Invest", links: [{ href: "/", label: "Markets", icon: "market" }, { href: "/pools", label: "Pools", icon: "pool" }, { href: "/borrow", label: "Borrow", icon: "coins" }, { href: "/portfolio", label: "Portfolio", icon: "portfolio" }] },
  { label: "Verify", links: [{ href: "/products/mag7/transparency", label: "Transparency", icon: "check" }, { href: "/methodology", label: "Methodology", icon: "book" }, { href: "/limitations", label: "Risks", icon: "shield" }] },
  { label: "Build", links: [{ href: "/developers", label: "Integrations", icon: "code" }, { href: "/issuers", label: "For issuers", icon: "building" }] },
];

/** The workspace's sidebar on a wide screen, grouped as a console groups its pages; on a phone the bottom bar stands in. */
function ProductSidebar({ preview }: { preview?: DesignScreen }) {
  const path = usePathname() ?? "/";
  const current = (href: string) => href === "/" ? path === "/" || path.startsWith("/products/mag7") && !path.endsWith("/transparency") : path === href || path.startsWith(`${href}/`);
  return <nav className="gmd-sidebar" aria-label="Workspace">
    {SIDEBAR.map(group => <div key={group.label} className="gmd-sidebar-group">
      <span className="gmd-sidebar-label">{group.label}</span>
      {group.links.map(link => <Link prefetch={false} key={link.href} href={preview && link.href === "/" ? designLink("markets") : link.href} aria-current={current(link.href) ? "page" : undefined}><Icon name={link.icon} size={16} /><span>{link.label}</span></Link>)}
    </div>)}
    <p className="gmd-sidebar-note"><b>Demo funds</b>Base Sepolia. Demo dollars and MAG7 have no value.</p>
  </nav>;
}

/** Under a page's title bar: the notice while the NAV record is late, then Ask Grabit for that page. */
export function PageGuide() { return <><NavDelayNotice /><AskGuide /></>; }

export function ProductShell({ children, section = "markets", preview }: { children: ReactNode; section?: ProductSection; preview?: DesignScreen }) {
  return <WalletAccountProvider><MarketProvider enabled={section === "markets" || section === "verify" || section === "portfolio"}><div className="gmd-app"><AskProvider launcher={!preview}>
    <a className="gmd-skip" href="#product-main">Skip to content</a>
    {preview && <div className="gmd-design-toolbar"><span><b>Design preview</b> Example account data. No transactions.</span><nav aria-label="Design screens">{(["markets", "product", "order", "portfolio", "transaction"] as const).map(screen => <Link prefetch={false} key={screen} href={designLink(screen)} aria-current={preview === screen ? "page" : undefined}>{({ markets: "Markets", product: "Product", order: "Order", portfolio: "Portfolio", transaction: "Transaction" })[screen]}</Link>)}</nav></div>}
    <ProductHeader section={section} preview={preview} />
    <div className="gmd-frame"><ProductSidebar preview={preview} /><div className="gmd-workspace">
    <main id="product-main" className="gmd-main">{children}</main>
    <footer className="gmd-footer"><div><b>Ganymede</b><span>US stock baskets on Base · Market data from Coinbase Chainlink NAV feeds on Base · Not investment advice</span></div><nav aria-label="Resources"><Link prefetch={false} href="/products/mag7/transparency">Transparency</Link><Link prefetch={false} href="/methodology">Methodology</Link><Link prefetch={false} href="/limitations">Risks</Link><Link prefetch={false} href="/developers">Integrations</Link><Link prefetch={false} href="/issuers">For issuers</Link></nav></footer>
    </div></div>
  </AskProvider></div></MarketProvider></WalletAccountProvider>;
}

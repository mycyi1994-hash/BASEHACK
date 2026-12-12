"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { BrandMark } from "../DesignElements";
import { Icon, type IconName } from "./Icons";
import { AskProvider } from "./AskGrabit";
import { MarketProvider } from "./MarketProvider";
import { WalletAccountProvider, useWalletAccount } from "./WalletAccount";
import { ClientConfigProvider, useClientConfig, useOptionalRoutes, type OptionalRoutes } from "./ClientConfig";
import { NavDelayNotice } from "./NavDelay";
import { GLYPHS } from "./Basegate";

/** "markets" is the home page (/), which ends with the MAG7 market; "mag7" is the MAG7 page itself. */
export type ProductSection = "markets" | "mag7" | "weekend" | "primitives" | "pools" | "borrow" | "options" | "verify" | "portfolio" | "activity" | "indexes" | "start" | "earn";
export type DesignScreen = "markets" | "product" | "order" | "portfolio" | "holding" | "activity" | "transaction";
export function designLink(screen: DesignScreen, scenario?: string) { return `/design-preview?screen=${screen}${scenario ? `&scenario=${scenario}` : ""}`; }

/** The wallet button in the header: connects the browser’s wallet; once connected, opens the portfolio. */
function HeaderWallet() {
  const { address, busy, connect } = useWalletAccount();
  if (address) return <Link prefetch={false} href="/portfolio" className="grb-wallet-chip"><i aria-hidden="true" />{address.slice(0, 6)}…{address.slice(-4)}</Link>;
  // With no wallet chosen yet, connect asks which: the browser's wallets, or Base Account.
  return <div className="grb-wallet-connect-box">
    <button type="button" className="grb-wallet-connect" disabled={busy} aria-haspopup="dialog" onClick={() => void connect()}><Icon name="wallet" size={17} />{busy ? "Connecting…" : "Connect wallet"}</button>
  </div>;
}

/** Which of the four tabs a page sits under. */
const NAV_SECTION: Record<ProductSection, "markets" | "earn" | "portfolio" | "verify" | null> = { markets: "markets", mag7: "markets", indexes: "markets", start: "markets", earn: "earn", options: "earn", pools: "earn", borrow: "earn", portfolio: "portfolio", activity: "portfolio", verify: "verify", weekend: "verify", primitives: null };

/** What opens under Markets and Earn: every product as its shape and a name, one click from any page. */
const NAV_MENUS = {
  markets: [{ href: "/products/mag7", label: "MAG7", sub: "7 stocks, 1 token", glyph: "mag7" }, { href: "/indexes", label: "Your index", sub: "Pick your stocks", glyph: "indexes" }],
  earn: [{ href: "/options", label: "Covered calls", sub: "Sell weekly calls", glyph: "calls" }, { href: "/options/puts", label: "Puts", sub: "Sell weekly puts", glyph: "puts" }, { href: "/pools", label: "Pools", sub: "Provide liquidity", glyph: "v4-pool" }, { href: "/borrow", label: "Borrow", sub: "Against MAG7", glyph: "borrow" }],
} as const;
type MenuKey = keyof typeof NAV_MENUS;

export function ProductHeader({ section = "markets", preview }: { section?: ProductSection | null; preview?: DesignScreen }) {
  // Four places, on the top bar and on a phone's bottom bar; Markets and Earn open their products on hover or focus.
  const links = [{ section: "markets", label: "Markets", href: "/", icon: "market" }, { section: "earn", label: "Earn", href: "/earn", icon: "coins" }, { section: "portfolio", label: "Portfolio", href: "/portfolio", icon: "portfolio" }, { section: "verify", label: "Status", href: "/status", icon: "check" }] as const;
  const current = section ? NAV_SECTION[section] : null;
  const path = usePathname() ?? "/";
  // A menu belongs to the page it opened on, so moving to another page closes it.
  const [opened, setOpened] = useState<{ key: MenuKey; path: string } | null>(null);
  const menu = opened?.path === path ? opened.key : null;
  const setMenu = (key: MenuKey | null) => setOpened(key ? { key, path } : null);
  useEffect(() => {
    if (!menu) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpened(null); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menu]);
  const opener = (key: string) => key in NAV_MENUS && !preview ? { onMouseEnter: () => setMenu(key as MenuKey), onFocus: () => setMenu(key as MenuKey), "aria-haspopup": "true" as const, "aria-expanded": menu === key } : { onMouseEnter: () => setMenu(null), onFocus: () => setMenu(null) };
  return <header className="grb-header">{!preview && <p className="grb-testnet-bar">You are on Base Sepolia. Balances are demo funds with no real value.</p>}<div className="grb-header-inner" onMouseLeave={() => setMenu(null)}><Link href={preview ? designLink("markets") : "/"} prefetch={false} className="grb-brand" aria-label="Basegate home"><BrandMark /><span>Basegate</span></Link><nav className="grb-navigation" aria-label="Primary navigation">{links.map(link => <Link prefetch={false} key={link.section} href={preview && (link.section === "markets" || link.section === "portfolio") ? designLink(link.section) : link.href} aria-current={current === link.section ? "page" : undefined} data-menu={link.section} {...opener(link.section)}><Icon name={link.icon} size={18} /><span>{link.label}</span></Link>)}</nav>
    {(Object.keys(NAV_MENUS) as MenuKey[]).map(key => <div key={key} className={`bg-menu is-${key}`} hidden={menu !== key} aria-label={key === "markets" ? "Markets products" : "Earn products"} role="group">
      {NAV_MENUS[key].map(item => { const glyph = GLYPHS[item.glyph]; return <Link prefetch={false} key={item.href} href={item.href} className="bg-menu-item" aria-current={path === item.href ? "page" : undefined} onClick={() => setMenu(null)}><svg viewBox="0 0 120 64" aria-hidden="true">{glyph.guide && <path className="bg-tile-guide" d={glyph.guide} />}<path className="bg-menu-line" d={glyph.line} /></svg><span><b>{item.label}</b><small>{item.sub}</small></span></Link>; })}
    </div>)}
    <div className="grb-header-end">{preview ? <span className="grb-example-account"><Icon name="wallet" size={17} />Example account</span> : <><span className="grb-network"><i aria-hidden="true" />Base Sepolia</span><HeaderWallet /><MobileMenu /></>}</div></div></header>;
}

type SidebarLink = { href: string; label: string; icon: IconName };

/**
 * The pages, grouped as Ganymede groups them: invest, verify, build. Status and Permissions are linked only when their routes
 * exist in this build (app/layout.tsx looks for the route files), so no link leads to a 404.
 */
function sidebarGroups(routes: OptionalRoutes): { label: string; links: SidebarLink[] }[] {
  const optional: SidebarLink[] = [...(routes.status ? [{ href: "/status", label: "Status", icon: "info" } as const] : []), ...(routes.permissions ? [{ href: "/permissions", label: "Permissions", icon: "lock" } as const] : [])];
  return [
    { label: "Invest", links: [{ href: "/", label: "Markets", icon: "market" }, { href: "/earn", label: "Earn", icon: "coins" }, { href: "/pools", label: "Pools", icon: "pool" }, { href: "/options", label: "Options", icon: "activity" }, { href: "/indexes", label: "Index builder", icon: "spark" }, { href: "/borrow", label: "Borrow", icon: "coins" }, { href: "/portfolio", label: "Portfolio", icon: "portfolio" }] },
    { label: "Verify", links: [{ href: "/products/mag7/transparency", label: "Transparency", icon: "check" }, { href: "/weekend", label: "Weekend record", icon: "moon" }, { href: "/methodology", label: "Methodology", icon: "book" }, { href: "/limitations", label: "Risks", icon: "shield" }, ...optional] },
    { label: "Build", links: [{ href: "/primitives", label: "Primitives", icon: "layers" }, { href: "/start", label: "Try it in 3 minutes", icon: "flag" }, { href: "/developers", label: "Integrations", icon: "code" }, { href: "/issuers", label: "For issuers", icon: "building" }] },
  ];
}

/** Below 931px the sidebar is hidden: every page of it, in the same groups, behind a menu button in the header. */
function MobileMenu() {
  const path = usePathname() ?? "/";
  const groups = sidebarGroups(useOptionalRoutes());
  const [open, setOpen] = useState<string | null>(null);
  const isOpen = open === path;
  useEffect(() => {
    if (!isOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(null); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [isOpen]);
  return <div className="grb-mobile-menu">
    <button type="button" className="grb-mobile-menu-button" aria-expanded={isOpen} aria-controls="grb-mobile-menu-panel" onClick={() => setOpen(isOpen ? null : path)}><Icon name={isOpen ? "close" : "menu"} size={20} /><span className="grb-more-label">{isOpen ? "Close" : "More"}</span></button>
    <nav id="grb-mobile-menu-panel" className="grb-mobile-menu-panel" aria-label="All pages" hidden={!isOpen}>
      {groups.map(group => <div key={group.label} className="grb-sidebar-group"><span className="grb-sidebar-label">{group.label}</span>
        {group.links.map(link => <Link prefetch={false} key={link.href} href={link.href} onClick={() => setOpen(null)} aria-current={sidebarCurrent(path, link.href) ? "page" : undefined}><Icon name={link.icon} size={16} /><span>{link.label}</span></Link>)}
      </div>)}
    </nav>
  </div>;
}

/** Home and MAG7 are marked only on their own page (Transparency sits under MAG7's path and has its own link); the rest also on the pages under them. */
const sidebarCurrent = (path: string, href: string) => href === "/" ? path === "/" || path === "/products/mag7" : path === href || path.startsWith(`${href}/`);

/** The workspace's sidebar on a wide screen, grouped as a console groups its pages; on a phone the bottom bar stands in. */
export function ProductSidebar({ preview }: { preview?: DesignScreen }) {
  const path = usePathname() ?? "/";
  const current = (href: string) => sidebarCurrent(path, href);
  const groups = sidebarGroups(useOptionalRoutes());
  return <nav className="grb-sidebar" aria-label="Workspace">
    {groups.map(group => <div key={group.label} className="grb-sidebar-group">
      <span className="grb-sidebar-label">{group.label}</span>
      {group.links.map(link => <Link prefetch={false} key={link.href} href={preview && link.href === "/" ? designLink("markets") : link.href} aria-current={current(link.href) ? "page" : undefined}><Icon name={link.icon} size={16} /><span>{link.label}</span></Link>)}
    </div>)}
    <p className="grb-sidebar-note"><b>Demo funds</b>Base Sepolia. Demo dollars and MAG7 have no value.</p>
  </nav>;
}

/**
 * Added to the Not an offer note while the one-click basket buy is on (the owner's decision of
 * 29 Nov 2026): it is the one part of the site that is not a demo, so the note says so.
 */
function RealFundsException() {
  const { oneClick } = useClientConfig();
  return oneClick.enabled ? <> The one exception to the demo is the one-click basket buy on the MAG7 and index pages: there a visitor buys Coinbase tokenized stocks on Aerodrome’s pools with their own funds from their own wallet on Base mainnet. Basegate never holds those funds, issues nothing and gives no advice.</> : null;
}

/** Under a page's title bar: the notice while the NAV record is late, then Ask Basegate for that page. */
/** What every page carries above its content: the closed-market line. The assistant stays one button away (bottom right). */
export function PageGuide() { return <NavDelayNotice />; }

export function ProductShell({ children, section = "markets", preview }: { children: ReactNode; section?: ProductSection; preview?: DesignScreen }) {
  return <ClientConfigProvider><WalletAccountProvider><MarketProvider enabled={section === "markets" || section === "mag7" || section === "verify" || section === "portfolio" || section === "options" || section === "start"}><div className="grb-app"><AskProvider launcher={!preview}>
    <a className="grb-skip" href="#product-main">Skip to content</a>
    {preview && <div className="grb-design-toolbar"><span><b>Design preview</b> Example account data. No transactions.</span><nav aria-label="Design screens">{(["markets", "product", "order", "portfolio", "transaction"] as const).map(screen => <Link prefetch={false} key={screen} href={designLink(screen)} aria-current={preview === screen ? "page" : undefined}>{({ markets: "Markets", product: "Product", order: "Order", portfolio: "Portfolio", transaction: "Transaction" })[screen]}</Link>)}</nav></div>}
    <ProductHeader section={section} preview={preview} />
    <div className="grb-frame"><div className="grb-workspace">
    <main id="product-main" className="grb-main">{children}</main>
    <footer className="grb-footer"><div><b>Basegate</b></div><nav aria-label="Resources"><Link prefetch={false} href="/start">Quick start</Link><Link prefetch={false} href="/weekend">When the market closes</Link><Link prefetch={false} href="/primitives">Primitives</Link><Link prefetch={false} href="/products/mag7/transparency">Transparency</Link><Link prefetch={false} href="/methodology">Methodology</Link><Link prefetch={false} href="/limitations">Risks</Link><Link prefetch={false} href="/permissions">Who can do what</Link><Link prefetch={false} href="/developers">Integrations</Link><Link prefetch={false} href="/issuers">For issuers</Link></nav><details className="bg-legal"><summary>Testnet demo · Not an offer · Not for U.S. persons</summary><p className="grb-disclaimer" role="note"><b>Not an offer.</b> A testnet demo: MAG7, dUSD and every balance here have no value, and nothing here is an offer or solicitation to buy or sell any security, a fund, or investment advice. No return is promised.<RealFundsException /> MAG7 and user-created indexes give no claim on any company’s shares and no shareholder, voting or dividend rights. Basegate is independent: it is not affiliated with, endorsed by or sponsored by Coinbase, Base, Chainlink, Aerodrome, Uniswap or any company named here. Not available to U.S. persons or in the United States and its territories.</p></details></footer>
    </div></div>
  </AskProvider></div></MarketProvider></WalletAccountProvider></ClientConfigProvider>;
}

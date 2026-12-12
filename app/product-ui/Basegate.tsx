"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { marketSession, type MarketSession } from "@/lib/stocks/market-session";
import { shortTime } from "@/lib/product-market";
import { marketProducts } from "./MarketCatalog";

/** The US session as this browser reads it now, every minute; null until the page has mounted, so the server and the first render agree. */
export function useSession(): MarketSession | null {
  const [session, setSession] = useState<MarketSession | null>(null);
  useEffect(() => {
    const read = () => setSession(marketSession(Date.now()));
    read();
    const timer = window.setInterval(read, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return session;
}

/**
 * The session band: the wave runs while the US market is open and lies flat while it is closed, so the
 * state of every order on the page reads at a glance. Still for visitors who ask for reduced motion.
 */
export function SessionWave({ session }: { session: MarketSession | null }) {
  const open = session?.open ?? false;
  const label = !session ? "Reading the US session…" : open ? "US market open" : session.nextOpenAt ? `US market closed · opens ${shortTime(session.nextOpenAt)}` : "US market closed";
  // One quiet pill. The weekend story stays one link away for screen readers and keyboards.
  return <div className={`bg-wave${open ? " is-open" : session ? " is-closed" : ""}`}>
    <span className="bg-wave-chip" role="status"><i aria-hidden="true" />{label}</span>
    <Link prefetch={false} href="/weekend" className="bg-wave-more">When the market closes</Link>
  </div>;
}

/** Slow contour lines behind the price: each period divides half the width, so sliding by half loops without a seam. */
const CONTOURS = Array.from({ length: 11 }, (_, i) => {
  const period = [480, 720, 1440][i % 3], amplitude = 5 + (i * 7) % 9, phase = i * 0.9, base = 24 + i * 46;
  let d = "";
  for (let x = 0; x <= 2880; x += 24) d += `${x ? " L" : "M"}${x} ${(base + amplitude * Math.sin((x / period) * 2 * Math.PI + phase)).toFixed(1)}`;
  return d;
});
export function Contour() {
  return <svg className="bg-contour" viewBox="0 0 2880 520" preserveAspectRatio="none" aria-hidden="true">{CONTOURS.map((d, i) => <path key={i} d={d} />)}</svg>;
}

type Glyph = { line: string; guide?: string };
/** Each product drawn as its shape: the basket's seven bars, an index's lines joining, an option's payoff, a pool's liquidity, a loan's path to its limit. */
export const GLYPHS: Record<string, Glyph> = {
  mag7: { line: "M16 54V34 M30 54V22 M44 54V28 M58 54V14 M72 54V30 M86 54V24 M100 54V36" },
  indexes: { line: "M12 14 C52 14 62 32 108 32 M12 32 H108 M12 50 C52 50 62 32 108 32" },
  calls: { line: "M12 54 L62 18 L108 18", guide: "M62 8 V58" },
  puts: { line: "M12 58 L56 22 L108 22", guide: "M56 8 V58" },
  "v4-pool": { line: "M12 32 C20 18 28 18 36 32 S52 46 60 32 L84 32 C92 18 100 18 108 32", guide: "M60 8 V58 M84 8 V58" },
  "range-pool": { line: "M12 56 C40 56 44 12 60 12 S80 56 108 56", guide: "M40 8 V58 M80 8 V58" },
  morpho: { line: "M12 54 C44 52 70 40 108 22", guide: "M12 14 H108" },
  borrow: { line: "M12 54 C44 52 70 40 108 22", guide: "M12 14 H108" },
};
const SHORT_NAMES: Record<string, string> = { mag7: "MAG7", indexes: "My index", morpho: "Borrow NVDAc", calls: "Calls", puts: "Puts", "v4-pool": "v4 pool", "range-pool": "Range pool", borrow: "Borrow MAG7" };
const MARKETS = new Set(["mag7", "indexes", "morpho"]);

/** Every product as a tile: its shape, a short name and a dot for its state. The full name and state are its accessible name. */
export function ProductTiles({ session }: { session: MarketSession | null }) {
  const products = marketProducts();
  const tile = (product: (typeof products)[number], index: number) => {
    const glyph = GLYPHS[product.id] ?? GLYPHS.mag7;
    // The basket's orders wait for the session; a product that is not deployed is grey.
    const tone = !product.live ? "off" : product.id === "mag7" && session && !session.open ? "closed" : "live";
    const state = tone === "off" ? product.state : tone === "closed" ? "Live, orders wait for the US session" : "Live";
    const external = product.href.startsWith("http");
    return <Link prefetch={false} key={product.id} href={product.href} className="bg-tile" data-category={product.category} style={{ animationDelay: `${(0.1 + index * 0.05).toFixed(2)}s` }} aria-label={`${product.name}. ${product.chain}. ${state}`} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>
      <svg viewBox="0 0 120 64" aria-hidden="true">{glyph.guide && <path className="bg-tile-guide" d={glyph.guide} />}<path className="bg-tile-line" pathLength={1} d={glyph.line} style={{ animationDelay: `${(0.35 + index * 0.07).toFixed(2)}s` }} /></svg>
      <span className="bg-tile-name">{SHORT_NAMES[product.id] ?? product.name}<i className={`bg-dot is-${tone}`} aria-hidden="true" /></span>
    </Link>;
  };
  const markets = products.filter(product => MARKETS.has(product.id));
  const earn = products.filter(product => !MARKETS.has(product.id));
  return <section className="bg-products" aria-label="Products">
    <div className="bg-group is-markets"><h2>Markets</h2><div className="bg-tiles">{markets.map(tile)}</div></div>
    <div className="bg-group is-earn"><h2>Earn</h2><div className="bg-tiles">{earn.map((product, index) => tile(product, index + markets.length))}</div></div>
  </section>;
}

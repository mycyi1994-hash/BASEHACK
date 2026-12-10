"use client";

import Link from "next/link";
import { POSITIONING } from "@/lib/positioning";
import { Icon } from "./Icons";
import { NowTiles, useMarketNow } from "./MarketNow";
import { CorePrimitives, Demonstrations } from "./Primitives";
import { HeroRecord } from "./HeroRecord";
import { MarketSection } from "./ProductScreens";

// The home page (/): the problem and the state now first, then the primitives built for it, then what
// was built with them. The MAG7 market, which used to be the whole page, is the demonstration at the
// end. Every figure is read live (app/product-ui/MarketNow.tsx) or comes from a pin in
// lib/deployment.ts; the copy is lib/positioning.ts.

export function HomeScreen() {
  const { market, retry } = useMarketNow();
  return <>
    <section className="grb-home-hero" aria-labelledby="home-title">
      <div className="grb-hero-copy">
        <h1 id="home-title">{POSITIONING.line}</h1>
        <p>{POSITIONING.explanation[0]}</p>
        <p>{POSITIONING.explanation[1]}</p>
        <div className="grb-page-actions">
          <Link prefetch={false} className="grb-pill is-start" href="/start"><Icon name="flag" size={15} />Try it in 3 minutes</Link>
          <Link prefetch={false} className="grb-pill" href="/weekend"><Icon name="moon" size={15} />What happens when the market closes</Link>
        </div>
      </div>
      <HeroRecord />
    </section>

    <section className="grb-home-block grb-now" aria-labelledby="now-title">
      <header className="grb-section-heading"><div><h2 id="now-title">Right now</h2><p>The feeds stop at the US close and the pools do not. Read from Base and this browser’s clock.</p></div></header>
      <NowTiles market={market} retry={retry} />
    </section>

    <section className="grb-home-block" aria-labelledby="primitives-title">
      <header className="grb-section-heading"><div><h2 id="primitives-title">Four primitives built for that gap</h2><p>Each is a contract another protocol can read or build on. Its state is what is deployed today.</p></div><Link prefetch={false} href="/primitives">All primitives <Icon name="arrow" size={15} /></Link></header>
      <CorePrimitives />
    </section>

    <section className="grb-home-block" aria-labelledby="built-title">
      <header className="grb-section-heading"><div><h2 id="built-title">Built with them</h2><p>{POSITIONING.explanation[2]}</p></div></header>
      <Demonstrations />
    </section>

    <div className="grb-home-block grb-home-market" id="demo-market">
      <header className="grb-section-heading"><div><h2>The demo market: MAG7</h2><p>One basket of seven tokenized US tech stocks, priced from the feeds above and recorded only while every gate passes.</p></div><Link prefetch={false} href="/products/mag7">Open MAG7 <Icon name="arrow" size={15} /></Link></header>
    </div>
    <MarketSection />
  </>;
}

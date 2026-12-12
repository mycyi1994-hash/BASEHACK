import Link from "next/link";
import { DocFolds } from "./product-ui/DocFolds";
import { PageGuide, ProductShell } from "./product-ui/ProductShell";
import { Icon } from "./product-ui/Icons";
import { DocumentBar, DocumentMenu } from "./product-ui/DocumentMenu";
import { engineEnv } from "@/lib/engine/api-helpers";
import { oneClickConfig } from "@/lib/oneclick/route";

const guides = {
  methodology: {
    title: "How your basket is priced.",
    intro: "MAG7 follows seven US technology companies through their Coinbase tokenized stocks on Base. Its net asset value (NAV) is the combined value of the token amounts one share tracks. On Base Sepolia, MAG7 holds none of these tokens and gives no claim on them.",
    sections: [
      ["Seven holdings, one basket", "Apple, Microsoft, NVIDIA, Amazon, Meta, Tesla and Alphabet start at approximately 14.29% each. Their weights move with market prices between quarterly rebalances."],
      ["A price for every holding", "Each share represents a fixed amount of each token until the next rebalance. We multiply those amounts by their prices from Coinbase’s Chainlink NAV feeds on Base and add the results. A feed publishes the share price times the token’s multiplier (reinvested dividends and corporate actions), so it is the token’s own price; the multiplier is shown and never applied twice. Each holding’s value is rounded down to six decimal places before adding."],
      ["Updated every five minutes in the US session", "New prices are published on Base Sepolia every five minutes from 04:00 to 20:00 New York time on weekdays, except NYSE holidays, when every feed has updated within its 24-hour heartbeat and Coinbase lists every token unpaused with its expected multiplier. The price time is shown beside the NAV. Orders and loans require a price less than one hour old, so outside the session cash orders at the fund close until it reopens."],
      ["Two price sources, checked on your device", "The Transparency page compares the basket’s value at the NAV feeds with its value at the tokens’ Aerodrome pool prices on Base mainnet. The comparison range is 1% of the whole basket’s NAV. Your browser also recalculates the holdings and checks that the price and supporting data match the published Base Sepolia record. The browser checks the calculation; it is not another market price source."],
      ["Quarterly rebalancing", "At the first available price update in each new calendar quarter, holdings return to equal weights at the basket’s current value. Changes to the constituent list use the same approach. Small rounding differences can occur. Adjustments by token issuers, including dividends and splits, are not reflected in the fixed amounts until the next rebalance."],
      ["Understanding fund size", "Fund size is the recorded number of shares multiplied by the NAV. Every share is a MAG7 token held in a wallet on Base Sepolia. MAG7 is a demo fund: these figures do not represent real assets held in custody."],
    ],
  },
  limitations: {
    title: "Understand what you’re using.",
    intro: "Basegate lets you explore stock baskets with demo funds. Price checks make the calculation easier to inspect, but do not guarantee asset backing, an executable price or an investment return.",
    sections: [
      ["Demo funds, no real asset ownership", "Demo dollars and MAG7 have no real value. No real money moves, and Basegate does not hold the underlying tokenized stocks. Orders run only on Base Sepolia, from your own wallet, with demo dollars (dUSD) that have no value. They create no legal rights to real stocks. The smart contracts are unaudited."],
      ["Investing from your wallet", "Connect wallet on Base Sepolia, claim demo dollars (dUSD) there, and invest from $10. Orders use the latest available NAV under one hour old; real funds may use different execution rules. Your MAG7 is a token in your own wallet, so it stays with you and shows on Portfolio. Aggregate fund activity is public, read from the contracts on Base Sepolia."],
      ["Market prices can differ", "The NAV feeds are reference values, and the Aerodrome pools on Base trade around the clock while the feeds hold their last value outside US market hours. Both may differ from the stocks’ exchange prices, and thin liquidity or large trades can move the pools. Both sources can agree and still be wrong. Pool valuations treat USDC as $1, which may not hold during a depeg."],
      ["What the 1% comparison means", "The comparison applies to the whole basket, not each stock. A new MAG7 price is withheld when the pool-based basket value differs by more than 1%. If pool prices cannot be reached, a price can still be published, but the comparison remains unavailable. The Transparency page repeats the comparison with current pool prices, which may have moved since publication."],
      ["Updates and availability", "Updates can be delayed. A correctly verified historical price may still be old: always check its timestamp. Missing or stale feeds, a paused or changed token at Coinbase, or a closed US session prevent a new NAV. Orders and loans stop accepting a price after one hour. Network or price-provider interruptions can also affect trading and verification."],
      ["What checking a price proves", "The check confirms that the holdings, calculation and published record agree. It does not confirm stock-market prices, custody or contract security. This site supplies the checking software and relies on Base Sepolia network access. Published records can also be checked independently."],
      ["Price history", "Price history remains on Base Sepolia. Full supporting holdings are available for the latest 12 updates, around one hour. Older prices may still be visible even when their detailed holdings can no longer be checked here."],
      ["Liquidity and borrowing", "Pool prices can move before an order completes, and providing liquidity can lose value relative to holding the tokens. A loan can be liquidated when it exceeds 65% of its MAG7 collateral value. Review each pool’s fees and your loan position before proceeding."],
    ],
  },
};

/**
 * Risks while the one-click basket buy is on (the owner's decision of 29 Nov 2026): the first section
 * no longer says that no real money moves, and the real-funds path gets its own section.
 */
const REAL_FUNDS_SECTIONS: [string, string][] = [
  ["Demo funds, no real asset ownership", "Demo dollars and MAG7 have no real value. Apart from buying the stocks directly, described next, no real money moves, and Basegate does not hold the underlying tokenized stocks. MAG7 orders run only on Base Sepolia, from your own wallet, with demo dollars (dUSD) that have no value. They create no legal rights to real stocks. The smart contracts are unaudited."],
  ["Buying the stocks directly uses real funds", "“Buy the seven stocks directly” on the MAG7 page and “Buy this index” on an index page are the one part of Basegate that is not a demo. They buy real Coinbase tokenized stocks with real USDC on Base mainnet, from your own wallet, through Aerodrome’s pools, within the limits per order and per day shown on the panel. A purchase cannot be undone here. Pool prices can differ from the NAV feeds and from the stocks’ exchange prices, and can move before a swap lands: each swap has a minimum and fails rather than fill below it, and with a wallet that sends the swaps one by one, some can go through and others fail. The tokens, the pools and the swap router are other parties’ contracts, which Basegate does not control and has not audited, and this path has not yet been used with a real wallet. Basegate never holds your funds, issues nothing, takes no fee and gives no advice. Coinbase tokenized stocks are not available to U.S. persons."],
];

export default function ProductGuide({ kind }: { kind: keyof typeof guides }) {
  const realFunds = kind === "limitations" && oneClickConfig(engineEnv()).enabled;
  const guide = realFunds ? { ...guides.limitations, sections: [...REAL_FUNDS_SECTIONS, ...guides.limitations.sections.slice(1)] } : guides[kind];
  return <ProductShell><DocumentBar current={kind} parent={{ href: "/products/mag7", label: "Magnificent 7 Basket" }} /><PageGuide />
    <div className="grb-document-layout"><DocumentMenu current={kind} />
      <article className="grb-document"><DocFolds /><header><h1>{guide.title}</h1><p>{guide.intro}</p></header>
        {guide.sections.map(([title, copy]) => <section key={title}><h2>{title}</h2><p>{copy}</p></section>)}
        {kind === "limitations" && <section><h2>Who holds a key</h2><p>An administrator can pause the fund, the lending market and the NAV registry, and the settlement relayer records the NAV every contract prices from. Neither can move your MAG7 or demo dollars, and several contracts have no key at all. <Link prefetch={false} href="/permissions">Who can do what</Link> lists every contract, its keys and what each can and cannot do.</p></section>}
        <footer><p>For demo investing. Not investment advice.</p><Link className="grb-button" href="/products/mag7">Explore MAG7 <Icon name="arrow" size={16} /></Link></footer>
      </article></div></ProductShell>;
}

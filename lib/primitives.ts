/**
 * Basegate's primitives: the contracts and rules built for the hours the Coinbase NAV feeds are frozen.
 * One list for the home page (the first four), the Primitives page (all eight) and the story page, so
 * each is named, described and linked the same way everywhere. MAG7, Borrow, the options desks and
 * the index builder are the demonstrations built with them.
 *
 * The state of each comes from the pins in lib/deployment.ts, never from this file: a primitive that
 * is not deployed says so. Every path under `source` and `tests` is a file in this repository
 * (tests/primitives.test.mjs checks that each exists).
 */
import { DEFAULT_SETTLEMENT_CHAIN } from "./chains";
import { NOT_DEPLOYED, NOT_DEPLOYED_MAINNET, deployment, mainnetDeployment } from "./deployment";
import { BASE_MAINNET } from "./stocks/constituents";

export const REPOSITORY = "https://github.com/mycyi1994-hash/BASEHACK";
/** A repository file on GitHub. */
export const sourceUrl = (path: string) => `${REPOSITORY}/blob/main/${path}`;

export type PrimitiveId = "session-guard" | "feed-nav" | "weekend-pools" | "session-options" | "publisher-gates" | "index-factory" | "guard-adapters" | "indicative-nav";

export type Primitive = {
  id: PrimitiveId;
  name: string;
  /** The contract or module, as its file names it. */
  contract: string;
  chain: string;
  /** One sentence: what it does. */
  summary: string;
  /** One sentence: what goes wrong without it. */
  without: string;
  source: readonly string[];
  tests: readonly string[];
  /** Where a visitor can try or see it. */
  tryIt: { href: string; label: string };
};

export const PRIMITIVES: readonly Primitive[] = [
  {
    id: "session-guard",
    name: "Session Guard",
    contract: "GrabitSessionGuard",
    chain: "Base Sepolia · Base mainnet",
    summary: "The US stock session computed on chain, NYSE holidays, early closes and daylight saving included through 2028, so a contract can refuse a price while the market is closed. Each guard is deployed in one of two modes: US trading hours (04:00 to 20:00 New York) or the hours the feeds are live (Sunday 20:00 to Friday 20:00).",
    without: "A contract that reads the feed directly cannot tell Friday’s last value from a live price.",
    source: ["contracts/GrabitSessionGuard.sol", "contracts/examples/SessionAwareConsumer.sol"],
    tests: ["onchain/test/GrabitSessionGuard.test.ts", "tests/market-session.test.mjs"],
    tryIt: { href: "/weekend#now", label: "See what it says now" },
  },
  {
    id: "feed-nav",
    name: "Basket NAV feed",
    contract: "GrabitFeedNav",
    chain: "Base mainnet",
    summary: "A basket’s NAV computed on chain from Coinbase’s NAV feeds and served as a standard Chainlink feed, with no owner and no setters; it refuses a feed past 24 h 15 min or a paused stock.",
    without: "A basket price needs a trusted publisher, or is computed off chain where nobody can check it.",
    source: ["contracts/GrabitFeedNav.sol"],
    tests: ["onchain/test/GrabitFeedNav.test.ts", "fixtures/base-tokenized-stocks/feed-nav-fork-run.json"],
    tryIt: { href: "/indexes", label: "Preview a basket NAV" },
  },
  {
    id: "weekend-pools",
    name: "Weekend-aware pools",
    contract: "GrabitRwaLiquidityHook, GrabitRangeLiquidityHook",
    chain: "Base Sepolia · Uniswap v4 hooks",
    summary: "Uniswap v4 pools that keep trading while the market is closed: a swap away from the last NAV pays 1% rising to 5%, a swap back toward it pays 0.30%.",
    without: "A pool quoting a frozen NAV sells to whoever knows the weekend’s news first, and its liquidity providers pay for it.",
    source: ["contracts/GrabitRwaLiquidityHook.sol", "contracts/GrabitRangeLiquidityHook.sol", "lib/stocks/closed-market.ts"],
    tests: ["onchain/test/ClosedMarketPools.test.ts"],
    tryIt: { href: "/pools#closed-market", label: "See the closed-market rule" },
  },
  {
    id: "session-options",
    name: "Session-settled options",
    contract: "GrabitCallDesk, GrabitPutDesk",
    chain: "Base Sepolia",
    summary: "Weekly calls and puts priced on chain that settle on the first NAV record at or after expiry, so a weekend expiry waits for the next session.",
    without: "An option that expires on a Saturday is settled at Friday’s price, whatever happened since.",
    source: ["contracts/GrabitCallDesk.sol", "contracts/GrabitPutDesk.sol", "contracts/GrabitBlackScholes.sol"],
    tests: ["onchain/test/GrabitCallDesk.test.ts", "onchain/test/GrabitPutDesk.test.ts"],
    tryIt: { href: "/options", label: "Open the options desk" },
  },
  {
    id: "publisher-gates",
    name: "Publisher gates",
    contract: "The NAV publisher",
    chain: "Worker → Base Sepolia",
    summary: "The NAV publisher records only while the session is open, every feed is fresh, no stock is paused and the pools are within 1%; otherwise it records why and publishes nothing.",
    without: "A publisher on a timer writes Friday’s value into Saturday’s record and calls it current.",
    source: ["lib/stocks/cycle.ts", "lib/stocks/oracle-registry.ts", "lib/stocks/coinbase-api.ts"],
    tests: ["tests/stocks-publication.test.mjs", "tests/stocks.test.mjs"],
    tryIt: { href: "/products/mag7/transparency", label: "Check a record yourself" },
  },
  {
    id: "index-factory",
    name: "Index factory",
    contract: "GrabitIndexFactory",
    chain: "Base mainnet",
    summary: "Anyone creates an index of up to ten Coinbase tokenized stocks with chosen weights; each index is its own basket NAV feed, with the same refusals.",
    without: "Every new basket needs its own audited price contract and someone to run it.",
    source: ["contracts/GrabitIndexFactory.sol", "lib/stocks/index-builder.ts"],
    tests: ["onchain/test/GrabitIndexFactory.test.ts", "tests/index-builder.test.mjs"],
    tryIt: { href: "/indexes", label: "Build an index" },
  },
  {
    id: "guard-adapters",
    name: "Session guard adapters",
    contract: "GrabitMorphoOracle, GrabitGuardedAggregator",
    chain: "Base mainnet · per integration",
    summary: "The Session Guard in the shapes lending protocols already read: an oracle in Morpho Blue’s interface and a price source with Chainlink’s latestAnswer(), whose price read reverts while the guard says closed.",
    without: "A lending market keeps borrowing and liquidating at Friday’s price all weekend, or has to be rewritten to ask what day it is.",
    source: ["contracts/adapters/GrabitMorphoOracle.sol", "contracts/adapters/GrabitGuardedAggregator.sol", "docs/INTEGRATING_SESSION_GUARD.md"],
    tests: ["onchain/test/GuardAdapters.test.ts", "fixtures/base-tokenized-stocks/guard-adapters-fork-run.json"],
    tryIt: { href: "/developers#base", label: "See how a market reads it" },
  },
  {
    id: "indicative-nav",
    name: "Weekend indicative value",
    contract: "GrabitIndicativeNav",
    chain: "Base mainnet · optional",
    summary: "While the feeds are frozen, the basket’s units at each Aerodrome pool’s 30-minute average price, beside the frozen NAV. It is indicative, not a NAV, and it gives a reason instead of a number when a pool’s history is too short or the pools are far from the last NAV.",
    without: "Over a weekend the only number on chain is Friday’s, and nothing says how far the pools have moved from it.",
    source: ["contracts/GrabitIndicativeNav.sol", "lib/stocks/indicative.ts"],
    tests: ["onchain/test/GrabitIndicativeNav.test.ts", "tests/indicative.test.mjs", "fixtures/base-tokenized-stocks/indicative-fork-run.json"],
    tryIt: { href: "/products/mag7#dex-gauge", label: "See the gauge now" },
  },
];

/** The four the home page leads with. */
export const CORE_PRIMITIVES: readonly PrimitiveId[] = ["session-guard", "feed-nav", "weekend-pools", "session-options"];
export const primitive = (id: PrimitiveId): Primitive => PRIMITIVES.find(entry => entry.id === id)!;

export type PrimitiveStatus = {
  /** LIVE when a deployed address is pinned; UNAVAILABLE with the reason otherwise. */
  state: "live" | "unavailable";
  text: string;
  /** The pinned contracts, each with its explorer page. */
  links: { label: string; href: string }[];
};

const mainnetLink = (address: string) => `${BASE_MAINNET.explorerUrl}/address/${address}`;
const sepoliaLink = (address: string) => `${DEFAULT_SETTLEMENT_CHAIN.explorerUrl}/address/${address}`;
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

/** The state of a primitive now, from the pins the build carries. */
export function primitiveStatus(id: PrimitiveId): PrimitiveStatus {
  const sepolia = deployment();
  const mainnet = mainnetDeployment();
  const none = (text: string): PrimitiveStatus => ({ state: "unavailable", text, links: [] });
  switch (id) {
    case "session-guard":
      return mainnet.sessionGuard
        ? {
          state: "live", text: "Deployed on Base.",
          links: [
            { label: `GrabitSessionGuard ${short(mainnet.sessionGuard)}`, href: mainnetLink(mainnet.sessionGuard) },
            ...(mainnet.sessionGuardFeedHours ? [{ label: `GrabitSessionGuard, feed hours ${short(mainnet.sessionGuardFeedHours)}`, href: mainnetLink(mainnet.sessionGuardFeedHours) }] : []),
          ],
        }
        : sepolia.sessionGuard
          // The guard that exists today: on Base Sepolia around the MAG7 NAV feed, read by both v4 hooks.
          ? {
            state: "live", text: `Deployed on ${DEFAULT_SETTLEMENT_CHAIN.name}, where both Uniswap v4 hooks read it before every swap. The two guards for Base mainnet (around the basket NAV feed) are not deployed yet.`,
            links: [{ label: `GrabitSessionGuard ${short(sepolia.sessionGuard)}`, href: sepoliaLink(sepolia.sessionGuard) }],
          }
          : none(`${NOT_DEPLOYED_MAINNET}. The app computes the same calendar, and the contract’s tests compare the two at every hour of 2026 to 2028 in both modes.`);
    case "feed-nav":
      return mainnet.indexFactory
        ? { state: "live", text: "Deployed on Base: every index the factory creates is one.", links: [{ label: `GrabitIndexFactory ${short(mainnet.indexFactory)}`, href: mainnetLink(mainnet.indexFactory) }] }
        : none(`${NOT_DEPLOYED_MAINNET}. Run on a Base mainnet fork against the app’s NAV; the run is recorded.`);
    case "weekend-pools": {
      const hooks = [sepolia.v4Pool?.hook ? { label: `GrabitRwaLiquidityHook ${short(sepolia.v4Pool.hook)}`, href: sepoliaLink(sepolia.v4Pool.hook) } : null, sepolia.rangePool?.hook ? { label: `GrabitRangeLiquidityHook ${short(sepolia.rangePool.hook)}`, href: sepoliaLink(sepolia.rangePool.hook) } : null].filter(link => link !== null);
      return hooks.length ? { state: "live", text: `Deployed on ${DEFAULT_SETTLEMENT_CHAIN.name}.`, links: hooks } : none(`${NOT_DEPLOYED}. The rule and its fee schedule are on the Pools page.`);
    }
    case "session-options": {
      const desks = [sepolia.callDesk ? { label: `GrabitCallDesk ${short(sepolia.callDesk)}`, href: sepoliaLink(sepolia.callDesk) } : null, sepolia.putDesk ? { label: `GrabitPutDesk ${short(sepolia.putDesk)}`, href: sepoliaLink(sepolia.putDesk) } : null].filter(link => link !== null);
      return desks.length ? { state: "live", text: `Deployed on ${DEFAULT_SETTLEMENT_CHAIN.name}.`, links: desks } : none(`${NOT_DEPLOYED}. The page still prices a call and a put from a NAV you type.`);
    }
    case "publisher-gates":
      return sepolia.registry
        ? { state: "live", text: `Recording to the NAV registry on ${DEFAULT_SETTLEMENT_CHAIN.name}.`, links: [{ label: `GrabitNavRegistry ${short(sepolia.registry)}`, href: sepoliaLink(sepolia.registry) }] }
        : none(`The NAV registry: ${NOT_DEPLOYED}, so no record is taken. The gates run in the tests against recorded Base responses.`);
    case "index-factory":
      return mainnet.indexFactory
        ? { state: "live", text: "Deployed on Base.", links: [{ label: `GrabitIndexFactory ${short(mainnet.indexFactory)}`, href: mainnetLink(mainnet.indexFactory) }] }
        : none(`${NOT_DEPLOYED_MAINNET}. The builder still previews any index live from the feeds.`);
    case "guard-adapters":
      // One per lending market, deployed by whoever runs that market; Basegate's reference pair is optional (--with-adapters).
      if (mainnet.morphoOracle && mainnet.guardedAggregator) {
        return { state: "live", text: "Reference oracles deployed on Base around the Coinbase NVDA feed. Each lending market deploys its own.", links: [{ label: `GrabitMorphoOracle ${short(mainnet.morphoOracle)}`, href: mainnetLink(mainnet.morphoOracle) }, { label: `GrabitGuardedAggregator ${short(mainnet.guardedAggregator)}`, href: mainnetLink(mainnet.guardedAggregator) }] };
      }
      return none(`${NOT_DEPLOYED_MAINNET}. Each lending market would deploy its own; both were run around the Coinbase NVDA feed on a Base mainnet fork, and the run is recorded.`);
    case "indicative-nav":
      return mainnet.indicativeNav
        ? { state: "live", text: "Deployed on Base. Indicative only, never a NAV.", links: [{ label: `GrabitIndicativeNav ${short(mainnet.indicativeNav)}`, href: mainnetLink(mainnet.indicativeNav) }] }
        : none(`${NOT_DEPLOYED_MAINNET}. The gauge computes the same figure in your browser while the US market is closed; the contract was run over the seven real pools on a Base mainnet fork.`);
  }
}

/** The demonstrations: each product page and the primitives it is built with. */
export const DEMONSTRATIONS: readonly { name: string; href: string; summary: string; uses: readonly PrimitiveId[] }[] = [
  { name: "MAG7 basket", href: "/products/mag7", summary: "A demo basket of seven Coinbase tokenized stocks, priced from their NAV feeds and recorded only when every gate passes.", uses: ["publisher-gates", "feed-nav"] },
  { name: "Borrow", href: "/borrow", summary: "Demo-dollar loans against MAG7 that stop new loans and liquidations once the last NAV record is an hour old.", uses: ["publisher-gates"] },
  { name: "Options", href: "/options", summary: "Weekly covered calls and cash-secured puts on MAG7, settled on the first record of the next session.", uses: ["session-options"] },
  { name: "Build your own index", href: "/indexes", summary: "Pick up to ten stocks and weights and get an on-chain price for the basket.", uses: ["index-factory", "feed-nav"] },
];

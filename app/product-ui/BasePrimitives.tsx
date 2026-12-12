"use client";

import { useEffect, useState, type ReactNode } from "react";
import { getAddress } from "viem";
import { shortTime } from "@/lib/product-market";
import { NOT_DEPLOYED, NOT_DEPLOYED_MAINNET, deployedAddress, deployment, explorerUrlOf, mainnetDeployment } from "@/lib/deployment";
import { BASE_MAINNET, COINBASE_STOCKS } from "@/lib/stocks/constituents";
import { closedSessionText } from "@/lib/stocks/market-session";
import { feedHoursLine } from "@/lib/story/market-now";
import { frozenLabel } from "@/lib/stocks/dex-nav-gauge";
import { guardText, readSessionGuard, type GuardStatus } from "@/lib/stocks/session-guard";
import { isCallDeskDeployed } from "@/lib/calls/api";
import { isPutDeskDeployed } from "@/lib/puts/api";
import { Icon } from "./Icons";
import { useDexNavGauge } from "./DexNavGauge";
import { useClock } from "./MarketNow";
import { useMarketSession } from "./NavDelay";
import { RealTokens } from "./RealTokens";

// "What's new on Base": the Base-specific primitives in one place, each with its state now (read
// live where it can be, otherwise the honest not-deployed state from lib/deployment.ts), two
// sentences on what it does, and how another protocol reads it.

type State = { tone: "live" | "stale" | "unavailable" | "checking"; text: string };
const LABEL = { live: "LIVE", stale: "STALE", unavailable: "UNAVAILABLE", checking: "Checking…" } as const;

const AAPL = COINBASE_STOCKS[0];
/** The integrator guide for the session guard and its adapters, in the public source. */
const GUARD_GUIDE = "https://github.com/mycyi1994-hash/BASEHACK/blob/main/docs/INTEGRATING_SESSION_GUARD.md";
const mainnetLink = (address: string) => `${BASE_MAINNET.explorerUrl}/address/${address}`;
const solidity = (address: string | null | undefined, what: string) => address ? getAddress(address) : `address(0) /* ${what}: ${NOT_DEPLOYED_MAINNET.toLowerCase()} */`;
const sepoliaSolidity = (address: string | null, what: string) => address ? getAddress(address) : `address(0) /* ${what}: ${NOT_DEPLOYED.toLowerCase()} */`;

function Primitive({ id, name, chain, state, link, children, code }: { id: string; name: string; chain: string; state: State; link: { href: string; label: string } | null; children: ReactNode; code: string }) {
  return <article className="grb-base-item" aria-labelledby={`base-${id}`}>
    <header><div><h3 id={`base-${id}`}>{name}</h3><span className="grb-base-chain">{chain}</span></div><span className={`grb-badge${state.tone === "unavailable" ? " is-muted" : ""}`}>{LABEL[state.tone]}</span></header>
    <p className="grb-base-state" role="status">{state.text}</p>
    <p>{children}</p>
    <details className="grb-code bg-code"><summary>How another contract or app reads it</summary><pre tabIndex={0} role="region" aria-label={`${name} code`}><code>{code}</code></pre></details>
    {link && <a className="grb-inline-link" href={link.href} target="_blank" rel="noreferrer">{link.label} <Icon name="external" size={14} /><span className="grb-sr-only"> (opens in a new tab)</span></a>}
  </article>;
}

/** The session guard on Base mainnet, read once pinned; null while it is not. */
function useGuard() {
  const pinned = mainnetDeployment().sessionGuard;
  const [read, setRead] = useState<{ status: GuardStatus | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!pinned) return;
    let alive = true;
    readSessionGuard().then(status => { if (alive) setRead({ status, error: null }); }).catch(() => { if (alive) setRead({ status: null, error: "The contract could not be read from Base just now." }); });
    return () => { alive = false; };
  }, [pinned]);
  return { pinned, read };
}

export function BasePrimitives() {
  const gauge = useDexNavGauge(null);
  const session = useMarketSession();
  const guard = useGuard();
  const { feedNav, indexFactory, indicativeNav, morphoOracle, morphoMarket } = mainnetDeployment();
  const sepoliaGuard = deployedAddress("sessionGuard");
  const desk = deployedAddress("callDesk");
  const putDesk = deployedAddress("putDesk");
  // The second mode by the app's calendar, once this browser's clock is known.
  const now = useClock();
  const feedHoursNow = now ? feedHoursLine(now, shortTime) : null;
  const calendar = session ? session.open ? `US session open by the app’s calendar${session.closesAt ? ` until ${shortTime(session.closesAt)}` : ""}.` : closedSessionText(session, shortTime) : "";

  const feeds: State = gauge.state === "loading" ? { tone: "checking", text: "Reading the seven feeds from Base…" }
    : gauge.gauge && gauge.gauge.state !== "unavailable" ? { tone: "live", text: `Read from Base block ${gauge.gauge.feeds.blockNumber.toLocaleString("en-US")} just now. ${gauge.gauge.state === "live" ? "Updating with the US session." : frozenLabel(gauge.gauge.frozenSince ?? gauge.gauge.feeds.blockTime, shortTime, gauge.gauge.feedsLive) + "."}` }
    : { tone: "unavailable", text: gauge.gauge?.state === "unavailable" ? `Could not be read just now: ${gauge.gauge.reason}` : "Could not be read just now." };
  const guardState: State = !guard.pinned ? { tone: "unavailable", text: `${NOT_DEPLOYED_MAINNET}. ${calendar}` }
    : !guard.read ? { tone: "checking", text: "Reading the guard from Base…" }
    : guard.read.status ? { tone: "live", text: guardText(guard.read.status, shortTime) } : { tone: "unavailable", text: guard.read.error ?? "Could not be read." };

  return <section id="base" className="grb-base-panel" aria-labelledby="base-title">
    <h2 id="base-title">What’s new on Base</h2>
    <p>The pieces of Basegate built for Base, each with its state now. Base mainnet contracts are read-only price contracts that hold nothing; Base Sepolia runs the demo market. Integrators can read any of them without asking us.</p>
    <div className="grb-base-grid">
      <Primitive id="feeds" name="Coinbase NAV feeds" chain="Base mainnet · Coinbase" state={feeds} link={{ href: mainnetLink(AAPL.feed), label: "AAPLc feed on Basescan" }}
        code={`import { createPublicClient, http, parseAbi } from "viem";
import { base } from "viem/chains";

const client = createPublicClient({ chain: base, transport: http() });
const [, answer, , updatedAt] = await client.readContract({
  address: "${getAddress(AAPL.feed)}", // ${AAPL.description}
  abi: parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)"]),
  functionName: "latestRoundData",
}); // 8 decimals, the token's multiplier already included`}>
        Coinbase publishes a Chainlink NAV feed for each tokenized stock on Base. Basegate prices MAG7, every index and the gauges from these seven feeds, read live in your browser as well as on the server.
      </Primitive>

      <Primitive id="feed-nav" name="GrabitFeedNav" chain={feedNav ? "Base mainnet" : "Base mainnet · proposed"} state={feedNav ? { tone: "live", text: "Pinned. Both session guards on Base mainnet wrap it." } : { tone: "unavailable", text: `${NOT_DEPLOYED_MAINNET}. Tested on a Base mainnet fork against the app’s NAV.` }} link={feedNav ? { href: mainnetLink(feedNav), label: "GrabitFeedNav on Basescan" } : null}
        code={`AggregatorV3Interface mag7 = AggregatorV3Interface(${solidity(feedNav, "GrabitFeedNav")});
(, int256 nav, , uint256 updatedAt, ) = mag7.latestRoundData(); // Σ units × feed answer, 8 decimals
// Or without reverting: (nav, oldestUpdatedAt, status, , ) = GrabitFeedNav(address(mag7)).navStatus();`}>
        The MAG7 NAV computed on chain from the seven Coinbase feeds and the basket’s units, served as a Chainlink feed. No owner and no setters: any lending market or vault that reads Chainlink can price MAG7 by changing one address.
      </Primitive>

      <Primitive id="session-guard" name="GrabitSessionGuard" chain="Base mainnet" state={guardState} link={guard.pinned ? { href: mainnetLink(guard.pinned), label: "GrabitSessionGuard on Basescan" } : null}
        code={`// Two guards per feed, one per session mode fixed at deployment:
//   Extended   US trading hours, Mon–Fri 04:00–20:00 New York (${solidity(guard.pinned, "GrabitSessionGuard")})
//   FeedHours  the hours the feeds are live, Sun 20:00 to Fri 20:00 New York (${solidity(mainnetDeployment().sessionGuardFeedHours, "GrabitSessionGuard, feed hours")})
AggregatorV3Interface guarded = AggregatorV3Interface(${solidity(guard.pinned, "GrabitSessionGuard")});
try guarded.latestRoundData() returns (uint80, int256 answer, uint256, uint256, uint80) {
  // The US session is open: settle at answer.
} catch (bytes memory reason) {
  // Reverts MarketClosed(SessionState state, uint256 nextOpen) on weekends, NYSE holidays,
  // outside 04:00–20:00 New York and from 17:00 on NYSE early-close days (calendar 2026–2028).
  // isSessionOpen() and sessionStatus() never revert.
}`}>
        Wraps any Chainlink feed and computes the US equity session on chain, NYSE holidays, early closes and daylight saving included. A protocol that must not settle on a frozen weekend price reads through it and gets a revert instead of a stale number. It comes in two modes: US trading hours, or the hours the feeds are live, which run on overnight.{session && feedHoursNow ? ` ${feedHoursNow}.` : ""}
      </Primitive>

      <Primitive id="guard-adapters" name="Session guard adapters" chain="Base mainnet · per integration" state={morphoOracle ? { tone: "live", text: `Reference instances pinned around the Coinbase NVDA feed: GrabitMorphoOracle ${getAddress(morphoOracle)} (NVDAc / USDC) and a latestAnswer() source. Each lending market can read these or deploy its own.${morphoMarket ? ` A Morpho Blue market priced by it exists: ${morphoMarket.slice(0, 10)}…, at app.morpho.org.` : ""}` } : { tone: "unavailable", text: `${NOT_DEPLOYED_MAINNET}. Each lending market deploys its own; tested on a Base mainnet fork around the Coinbase NVDA feed.` }} link={{ href: GUARD_GUIDE, label: "Integrator guide in the public source" }}
        code={`// A Morpho Blue market's IOracle: NVDAc (8 decimals) collateral, USDC (6 decimals) loan token.
GrabitMorphoOracle oracle = new GrabitMorphoOracle(guard, address(0), 8, 6, 24 hours + 15 minutes, 0, false);
uint256 price = oracle.price(); // scaled by 1e36; reverts MarketClosed(state, nextOpen) while closed

// A source for an oracle that reads Chainlink's latestAnswer(): the same revert, never zero.
GrabitGuardedAggregator source = new GrabitGuardedAggregator(guard, 24 hours + 15 minutes, false);
int256 answer = source.latestAnswer();`}>
        Two small contracts put the guard under lending protocols as they are: an oracle in Morpho Blue’s interface and a price source with Chainlink’s older latestAnswer() read. While the US session is closed the price read reverts, so borrowing and liquidations wait for the next session instead of using a frozen price. Basegate is not affiliated with those protocols.
      </Primitive>

      <Primitive id="indicative" name="Weekend indicative value" chain="Base mainnet · optional" state={indicativeNav ? { tone: "live", text: "Pinned. The DEX-vs-NAV gauge reads it beside its own figure while the US market is closed." } : { tone: "unavailable", text: `GrabitIndicativeNav: ${NOT_DEPLOYED_MAINNET}. The DEX-vs-NAV gauge on the MAG7 page computes the same figure in your browser while the US market is closed.` }}
        link={indicativeNav ? { href: mainnetLink(indicativeNav), label: "GrabitIndicativeNav on Basescan" } : null}
        code={`IGrabitIndicativeNav indicative = IGrabitIndicativeNav(${solidity(indicativeNav, "GrabitIndicativeNav")});
// Official NAV while the US session is open, the pools' 30-minute TWAP while it is closed.
(int256 value, uint8 source, uint256 updatedAt) = indicative.sessionAwareValue(); // source 1: indicative
// Without reverting: status 2 a pool's history is too short, 3 its average is far from its last
// trade, 6 the value is more than 15% from the frozen NAV.
(int256 twapValue, int256 frozenNav, int256 gapBps, uint8 status, ) = indicative.indicativeStatus();`}>
        From Friday’s close to Monday’s open the NAV feeds hold one number while the Aerodrome pools trade. This values the basket’s units at each pool’s 30-minute average price, as a reference for display and quoting bands. It is indicative, not a NAV: nothing here settles, lends or liquidates on it, and nothing else should.
      </Primitive>

      <Primitive id="index-factory" name="GrabitIndexFactory" chain="Base mainnet" state={indexFactory ? { tone: "live", text: "Pinned. Its indexes are listed on Indexes and at GET /api/v1/indexes." } : { tone: "unavailable", text: `${NOT_DEPLOYED_MAINNET}. The Indexes page still previews any index live from the feeds.` }}
        link={indexFactory ? { href: mainnetLink(indexFactory), label: "GrabitIndexFactory on Basescan" } : null}
        code={`IGrabitIndexFactory factory = IGrabitIndexFactory(${solidity(indexFactory, "GrabitIndexFactory")});
address index = factory.createIndex("Chips", "CHIP", feeds, weightsBps); // up to 10 feeds, weights sum to 10,000
(, int256 nav, , , ) = AggregatorV3Interface(index).latestRoundData(); // starts at $100.00`}>
        Anyone can create an index of up to ten Coinbase tokenized stocks and get a Chainlink-compatible price for it, computed on chain. The user pays the gas; no value moves and the index holds nothing.
      </Primitive>

      <Primitive id="weekend-pools" name="Weekend-aware v4 pools" chain="Base Sepolia · Uniswap v4 hooks" state={sepoliaGuard ? { tone: "live", text: `Pinned. ${calendar}` } : { tone: "unavailable", text: `${NOT_DEPLOYED}. ${calendar}` }}
        link={explorerUrlOf("sessionGuard") ? { href: explorerUrlOf("sessionGuard")!, label: "The pools’ session guard on Basescan" } : null}
        code={`IHook hook = IHook(${sepoliaSolidity(deployment().v4Pool?.hook ?? null, "GrabitRwaLiquidityHook")});
uint24 buyFee = hook.swapFee(true);   // away from the last NAV while closed: 1% rising to 5% over 24 h
uint24 sellFee = hook.swapFee(false); // toward it: 0.30%, and reverts CrossedNav past the NAV
address guard = hook.sessionGuard();  // the GrabitSessionGuard it reads`}>
        Both MAG7 pools keep trading on the last NAV for up to four days while the US market is closed. A trade that pushes the price away from that NAV pays a fee that rises with the record’s age; a trade back toward it pays the normal fee, so the pool never freezes.
      </Primitive>

      <Primitive id="call-desk" name="Covered call desk" chain="Base Sepolia" state={isCallDeskDeployed() ? { tone: "live", text: "Pinned. GET /api/v1/mag7/calls serves the current epoch." } : { tone: "unavailable", text: `GrabitCallDesk: ${NOT_DEPLOYED}.` }}
        link={desk ? { href: explorerUrlOf("callDesk")!, label: "GrabitCallDesk on Basescan" } : null}
        code={`IGrabitCallDesk desk = IGrabitCallDesk(${sepoliaSolidity(desk, "GrabitCallDesk")});
(uint256 perShare, uint256 premium, uint256 nav, uint64 navAt) = desk.quote(1e6); // one MAG7 call
desk.buyCalls(1e6, premium * 101 / 100); // dUSD approved first; reverts if the price rose past 1%`}>
        Weekly covered calls on MAG7: holders deposit, anyone buys calls priced on chain with Black–Scholes from the latest NAV, and each epoch settles on the first NAV record after expiry. No owner, administrator or pause.
      </Primitive>

      <Primitive id="put-desk" name="Cash-secured put desk" chain="Base Sepolia" state={isPutDeskDeployed() ? { tone: "live", text: "Pinned. GET /api/v1/mag7/puts serves the current epoch." } : { tone: "unavailable", text: `GrabitPutDesk: ${NOT_DEPLOYED}.` }}
        link={putDesk ? { href: explorerUrlOf("putDesk")!, label: "GrabitPutDesk on Basescan" } : null}
        code={`IGrabitPutDesk desk = IGrabitPutDesk(${sepoliaSolidity(putDesk, "GrabitPutDesk")});
(uint256 perShare, uint256 premium, uint256 nav, uint64 navAt) = desk.quote(1e6); // a put on one MAG7
desk.buyPuts(1e6, premium * 101 / 100); // dUSD approved first; pays max(strike − NAV, 0) in dUSD at expiry`}>
        Weekly cash-secured puts on MAG7: writers deposit demo dollars, the desk sells puts on at most collateral ÷ strike shares, priced on chain with Black–Scholes, and each epoch settles in dUSD on the first NAV record after expiry. No owner, administrator or pause.
      </Primitive>

      <RealTokens />
    </div>
  </section>;
}

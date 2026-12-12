# Integrating GrabitSessionGuard

For a protocol on Base that prices Coinbase tokenized stocks (or a basket of them) and must not
settle, lend or liquidate against a frozen price. Base's tokenized-stocks docs: the NAV feeds update
"during market hours only" and "never settle or liquidate against a frozen feed".

`GrabitSessionGuard` wraps one Chainlink `AggregatorV3Interface` feed and computes on chain, from
`block.timestamp`, whether the US equity session is open. It has no owner, no setters and no pause.
Two small adapters put it under existing lending protocols without changing them.

Basegate is not affiliated with, endorsed by or sponsored by Coinbase, Base, Chainlink, Morpho, Aave or
NYSE. The contracts are unaudited. Nothing here is deployed yet.

## Addresses

| Contract | Base mainnet (8453) |
| --- | --- |
| `GrabitSessionGuard` around `GrabitFeedNav` (MAG7), `Extended` | after deploy (`BASE_MAINNET_DEPLOYMENT.sessionGuard` in `lib/deployment.ts`, `null` now) |
| `GrabitSessionGuard` around `GrabitFeedNav` (MAG7), `FeedHours` | after deploy (`BASE_MAINNET_DEPLOYMENT.sessionGuardFeedHours`, `null` now) |
| `GrabitSessionGuard` around a single Coinbase NAV feed | deploy your own: `new GrabitSessionGuard(feed, mode)`, about 1.25 million gas |
| `GrabitMorphoOracle`, `GrabitGuardedAggregator` | per integration: one per market or price source, deployed by the integrator |

The seven MAG7 feeds are pinned in `lib/stocks/constituents.ts` (for example Coinbase NVDA,
`0x04689a41629776563e6822f76f2e57d148d28513`, 8 decimals); all 14 are in
`fixtures/base-tokenized-stocks/nav-feeds.json`. A guard is bound to one feed for life; a guard for
another feed is another deployment.

## The session, and which mode to choose

A guard's mode is fixed at deployment (`SessionMode`, readable as `mode()`). Both use the same
calendar: New York time with daylight saving computed on chain, NYSE's full-day holidays and early
closes for 2026, 2027 and 2028.

| | `Extended` (0): US trading hours | `FeedHours` (1): the feed is live |
| --- | --- | --- |
| Open | Monday to Friday, 04:00 to 20:00 New York (pre-market through after-hours) | from 20:00 New York the evening before each trading day to that day's close: Sunday 20:00 to Friday 20:00 without a break in an ordinary week |
| Nights | closed 20:00 to 04:00 | open |
| Weekend | closed Friday 20:00 to Monday 04:00 | closed Friday 20:00 to Sunday 20:00 |
| Full-day holiday | closed all day | closed from 20:00 the evening before to 20:00 on the holiday |
| Early-close day | closed from 17:00 | closed from 17:00 |
| Choose it when | your rule is about the US market's own hours: a publisher that records "in session", a pool that widens its fee when New York is closed (Basegate's own pools and publisher use this one) | your rule is "never use a frozen feed": a lending market that should keep liquidating whenever the price is moving, and stop only when it is not |

Why two. The Coinbase NAV feeds are 24/5 feeds. Chainlink publishes the schedule of its 24/5 US
equities data (docs.chain.link/data-streams/market-hours): weekly open "20:00 Sun", weekly close
"20:00 Fri", no daily breaks, the NYSE holiday calendar, with an overnight session "8:00pm–4:00am Sun
evening–Fri morning". The feeds on Base follow it: of the 1,941 rounds the seven MAG7 feeds wrote
from 15 to 27 November 2026 (`fixtures/base-tokenized-stocks/feed-rounds-history.json`), every one
falls inside `FeedHours`, with no exception: none on a Saturday, none on a Sunday before 20:00, none
between Wednesday 20:00 and 20:00 on Thanksgiving, and all seven within a minute of each of those
20:00 reopenings. 254 of them fall outside `Extended`, all between 20:00 and 04:00. A lending market
behind an `Extended` guard cannot liquidate for eight hours every night although the price is live;
behind a `FeedHours` guard it stops only when the feed does.

What neither mode knows: that the feeds resume at 20:00 on a holiday's evening is observed once
(Thanksgiving 2026), not stated in Chainlink's docs; an unscheduled closure is in no calendar. Keep a
staleness limit in either mode.

After the calendar, from 2029-01-01 00:00 New York (`CALENDAR_END`), and before 2026, both modes
report `CalendarExpired` and stay closed.

```solidity
interface IGrabitSessionGuard {
    // 0 Open, 1 Weekend, 2 Holiday, 3 BeforeOpen, 4 AfterClose, 5 CalendarExpired, 6 EarlyClose
    error MarketClosed(uint8 state, uint256 nextOpen); // nextOpen: unix seconds, 0 when none is known

    function mode() external view returns (uint8);                       // 0 Extended, 1 FeedHours
    function isSessionOpen() external view returns (bool);               // in this guard's mode
    function sessionStatus() external view returns (uint8 state, uint256 nextOpen, uint256 closesAt);
    function sessionStatusAt(uint256 timestamp) external view returns (uint8 state, uint256 nextOpen, uint256 closesAt);
    // Either mode from any guard. In FeedHours closesAt is the end of the unbroken stretch (Friday 20:00 in an ordinary week).
    function sessionStatusFor(uint8 mode, uint256 timestamp) external pure returns (uint8 state, uint256 nextOpen, uint256 closesAt);
    function isHoliday(uint256 dayNumber) external pure returns (bool);       // days since 1970-01-01, New York date
    function isEarlyCloseDay(uint256 dayNumber) external pure returns (bool);

    // AggregatorV3Interface, the wrapped feed's own values
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);
    function latestRoundData()          // reverts MarketClosed while the session is closed
        external view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
    function latestRoundDataUnchecked() // never checks the session
        external view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
    function getRoundData(uint80 roundId) // history, not gated
        external view returns (uint80, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}
```

## A plain consumer

Anything that reads `latestRoundData()` takes the guard's address in place of the feed's. Outside
the session the read reverts and the revert reaches your caller, who learns when to come back.
Keep your own staleness limit: the guard says the market is open, not that the feed has moved.

```solidity
contract Settler {
    IGrabitSessionGuard public immutable guard;
    uint256 public constant MAX_PRICE_AGE = 24 hours + 15 minutes; // the feeds' 24-hour heartbeat, with a margin

    error StalePrice(uint256 updatedAt);
    error InvalidPrice();

    constructor(address guard_) { guard = IGrabitSessionGuard(guard_); }

    function settlementPrice() public view returns (uint256) {
        (, int256 answer,, uint256 updatedAt,) = guard.latestRoundData(); // MarketClosed(state, nextOpen) off-hours
        if (answer <= 0) revert InvalidPrice();
        if (block.timestamp - updatedAt > MAX_PRICE_AGE) revert StalePrice(updatedAt);
        return uint256(answer); // 8 decimals
    }

    function canSettleNow() external view returns (bool open, uint256 nextOpen) {
        uint8 state;
        (state, nextOpen,) = guard.sessionStatus(); // never reverts
        open = state == 0;
    }
}
```

`contracts/examples/SessionAwareConsumer.sol` is the same idea with tests. A Uniswap v4 hook that
asks on every swap reads `isSessionOpen()`, which computes the state alone.

## Morpho Blue: `GrabitMorphoOracle`

Morpho Blue's oracle interface is one function (github.com/morpho-org/morpho-blue,
`src/interfaces/IOracle.sol`, commit `f8631a2`): `price()` "returns the price of 1 asset of
collateral token quoted in 1 asset of loan token, scaled by 1e36", that is with
`36 + loan token decimals − collateral token decimals` decimals of precision.
`contracts/adapters/GrabitMorphoOracle.sol` computes it with the scale factor of Morpho's own
`MorphoChainlinkOracleV2` (github.com/morpho-org/morpho-blue-oracles, commit `198d2b1`), one base
feed and at most one quote feed:

```
SCALE_FACTOR = 10 ** (36 + loanTokenDecimals + quoteFeedDecimals − collateralDecimals − baseFeedDecimals)
price        = SCALE_FACTOR × baseAnswer / quoteAnswer        (quoteAnswer = 1 without a quote feed)
```

```solidity
// Collateral NVDAc (8 decimals), loan token USDC (6 decimals).
// FeedHours: the market's oracle answers whenever the feed is live, nights included.
GrabitSessionGuard guard = new GrabitSessionGuard(NVDA_FEED, GrabitSessionGuard.SessionMode.FeedHours); // Coinbase NVDA, 8 decimals
GrabitMorphoOracle oracle = new GrabitMorphoOracle(
    address(guard),
    address(0),        // quote feed: none, USDC counts as $1 (or Chainlink USDC / USD to price it)
    8,                 // collateral token decimals
    6,                 // loan token decimals
    24 hours + 15 minutes, // oldest collateral answer accepted while the session is open
    0,                 // oldest loan-token answer; unused without a quote feed
    false              // strict: revert MarketClosed while the US session is closed
);
// SCALE_FACTOR = 1e26; an answer of 149.61143864 gives price() = 1.4961143864e36.
morpho.createMarket(MarketParams(USDC, NVDAC, address(oracle), irm, lltv));
```

**What a closed session means for the market.** Morpho Blue reads the oracle in `borrow` and
`withdrawCollateral` (through `_isHealthy`, and only for an account that has debt) and in
`liquidate`. In strict mode `price()` reverts `MarketClosed(state, nextOpen)` while the session is
closed. The adapter has no mode of its own; it follows the guard it is given. With a `FeedHours`
guard that is from Friday 20:00 to Sunday 20:00 New York, around a holiday and after an early close;
with an `Extended` guard it is also every night from 20:00 to 04:00. While closed:

- no new borrowing, no collateral out of an indebted position, **no liquidation**: that is the point;
- supplying, withdrawing supplied liquidity, repaying and adding collateral never read the oracle
  and keep working; an account with no debt can always take its collateral out;
- interest keeps accruing and the underlying can gap at the next open, so a position can be under
  water when the session reopens and is liquidated at the first price of that session. Choose the
  LLTV for a gap of a whole weekend (the longest closure in the calendar is 83 hours in `Extended`
  and 75 hours in `FeedHours`: Thursday 24 December 2026 17:00 to Sunday 20:00).

The constructor flag `serveLastPriceWhileClosed = true` is the other mode: while the session is
closed `price()` returns the feed's last answer however old (still never a non-positive one), so
the market keeps liquidating on the frozen price. Base's docs warn against exactly that; the mode
exists for a market that prefers it knowingly. The mode is immutable.

Checks on every read: a positive answer, at most `maxBaseAge` old while the session is open and
never dated in the future; with a quote feed, a positive answer at most `maxQuoteAge` old at any
hour. Morpho's own oracle makes no staleness check. An arithmetic overflow reverts.

## Aave-style oracles: `GrabitGuardedAggregator`

`GrabitSessionGuard` is a drop-in for a consumer of `AggregatorV3Interface.latestRoundData()`. It
has no `latestAnswer()`, which Aave v3's oracle reads (github.com/aave-dao/aave-v3-origin,
`src/contracts/misc/AaveOracle.sol`, commit `8305565`):

```solidity
int256 price = source.latestAnswer();
if (price > 0) return uint256(price); else return _fallbackOracle.getAssetPrice(asset);
```

`contracts/adapters/GrabitGuardedAggregator.sol` adds Chainlink's older `AggregatorInterface` reads
on top of a guard: `latestAnswer`, `latestTimestamp`, `latestRound`, `getAnswer`, `getTimestamp`,
with `latestRoundData`, `getRoundData`, `decimals`, `description` and `version`.

```solidity
GrabitGuardedAggregator source = new GrabitGuardedAggregator(
    address(guard),
    24 hours + 15 minutes, // oldest answer served while the session is open
    false                  // strict
);
// The pool's oracle administrator then names it as the asset's source (setAssetSources in AaveOracle).
```

- While the session is closed every "latest" read reverts `MarketClosed`, so `getAssetPrice` reverts
  and with it every action that needs the asset's price: borrowing, withdrawing collateral from an
  indebted account, liquidating. An account's health is computed over all its assets, so a closed
  stock stops those actions for every account that holds it as collateral or debt.
- It never returns zero or less: Aave's oracle would silently use its fallback oracle. It reverts
  `InvalidPrice(answer)` instead.
- `maxAge` is the only staleness limit an Aave-style oracle gets: `StalePrice(updatedAt, maxAge)`.
- `getRoundData`, `getAnswer` and `getTimestamp` are the feed's history and are not gated;
  `getAnswer` and `getTimestamp` answer 0 for a round that does not exist. `aggregator()` and the
  interface's events are not provided (AaveOracle reads neither).

## A weekend reference: `GrabitIndicativeNav`

While the guard says closed the feed holds its last answer. For a quote, a display or a risk band
over the weekend, `contracts/GrabitIndicativeNav.sol` values a `GrabitFeedNav`'s basket at each
constituent's Aerodrome Slipstream pool as a TWAP. **It is indicative, a DEX price and not a NAV: do
not settle, lend or liquidate on it.** Its `description()` ends " indicative (DEX TWAP)".

```solidity
interface IGrabitIndicativeNav {
    // 0 Ok, 1 PoolCallFailed, 2 WindowNotCovered, 3 TwapSpotDeviation,
    // 4 FeedCallFailed, 5 NonPositiveAnswer, 6 OutsideNavBand
    function indicativeStatus() external view
        returns (int256 value, int256 frozenNav, int256 deviationBps, uint8 status, uint256 index);
    // source: 0 OfficialNav (US session open), 1 IndicativeTwap (closed). Reverts if the one that applies is not Ok.
    function sessionAwareValue() external view returns (int256 value, uint8 source, uint256 updatedAt);
    function sessionAwareStatus() external view
        returns (int256 value, uint8 source, uint256 updatedAt, uint8 officialStatus, uint8 indicative, uint256 index);
    function latestRoundData() external view // the indicative value, 8 decimals; reverts unless status is Ok
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

contract WeekendQuote {
    IGrabitIndicativeNav public immutable indicative;
    constructor(address indicative_) { indicative = IGrabitIndicativeNav(indicative_); }

    /// A reference value and whether it is the official NAV. Never settle on source 1.
    function reference() external view returns (int256 value, bool official) {
        uint8 source;
        (value, source,) = indicative.sessionAwareValue();
        official = source == 0;
    }
}
```

- value = Σ floor(units × price / 1e18) with 8 decimals, the units those of the `GrabitFeedNav`; the
  price is `1.0001^(average tick)` over the window (30 minutes for MAG7), USDC counted as exactly $1.
- `WindowNotCovered`: the pool's observations do not reach back over the window. `TwapSpotDeviation`:
  its average tick is more than 100 ticks (about 1%) from its spot tick. `OutsideNavBand`: the value
  is more than 15% from the frozen NAV (the same units at the feeds' last answers).
- A TWAP can be pushed by anyone who holds a thin weekend pool away from the market for the window;
  the two bounds limit how far, not whether.
- Address: after deploy, and only if it is deployed (`BASE_MAINNET_DEPLOYMENT.indicativeNav`, `null`
  now; it is optional, `npm run deploy:mainnet-readonly -- --with-indicative`).
- Run on a Base mainnet fork over the seven real pools (`npm run fork:indicative`): on Sat 28 Nov 2026
  15:00 UTC it answered $99.59826560 against a frozen NAV of $100.00000005 (−0.40%). A read costs
  about 765,000 gas there, so read it off chain or from a keeper, not in a hot path.

## Gas

Measured on Hardhat with a mock feed (`onchain/test/GrabitSessionGuard.test.ts`,
`GuardAdapters.test.ts`), execution only (`estimateGas` less the 21,000 base):

| Read | Gas |
| --- | --- |
| `isSessionOpen()`, `Extended`, before 17:00 New York | 8,711 |
| `isSessionOpen()`, `Extended`, from 17:00 (also asks whether the day is an early close) | 8,893 |
| `isSessionOpen()`, `FeedHours`, by day | 8,714 |
| `isSessionOpen()`, `FeedHours`, from 20:00 (asks whether tomorrow is a trading day) | 8,783 |
| `sessionStatus()`, `Extended`, while open | 24,324 |
| `sessionStatus()`, `FeedHours`, on a Monday night (its close is Friday's, four days on) | 28,321 |
| `sessionStatus()` on a Thursday night before a Friday holiday (the longest next-open search) | 19,900 (`Extended`), 19,821 (`FeedHours`) |
| guard `latestRoundData()` while open, with the mock feed's read | 38,889 (`Extended`), 42,886 (`FeedHours`, at night) |
| `GrabitMorphoOracle.price()` strict, no quote feed | 27,816 |
| `GrabitMorphoOracle.price()` with a quote feed | 42,510 |
| `GrabitGuardedAggregator.latestAnswer()` | 27,745 |

Against the real Coinbase NVDA feed on a Base mainnet fork, `price()` was estimated at 53,093 gas
with the base (`npm run fork:guard-adapters`).

## What was run against Base

`npm run fork:guard-adapters` in `onchain/` deploys the guard around the real Coinbase NVDA feed and
the adapters on Hardhat forks of Base mainnet at three pinned blocks and compares each read with the
app's calendar and arithmetic (`fixtures/base-tokenized-stocks/guard-adapters-fork-run.json`):

| Block | New York time | Guard | `GrabitMorphoOracle.price()` (strict) |
| --- | --- | --- | --- |
| 63015124 | Fri 27 Nov 2026 10:30 | `Open` | 1472261561900000000000000000000000000 (NVDA $147.22615619) |
| 63141124 | Fri 27 Nov 2026 17:30, an NYSE early close | `EarlyClose` | reverts `MarketClosed(6, 1796029200)` (Mon 30 Nov 04:00 New York) |
| 63438124 | Sat 28 Nov 2026 10:00 | `Weekend` | reverts `MarketClosed(1, 1796029200)` |

In last-price mode the two closed blocks answer 1496114386400000000000000000000000000, Friday's
last NVDA answer ($149.61143864, updated 13:35 New York).

## Limits to know before you rely on it

- **The calendar is a constant.** It ends with 2028 and then reports `CalendarExpired`: every strict
  read reverts for good. Plan to move to a newer guard before then; an immutable market cannot
  change its oracle, so an oracle that must outlive 2028 should not be the strict one.
- **An unscheduled closure is not in it.** A market-wide halt, a day of mourning or a weather
  closure NYSE announces later makes the guard say open while the feed is frozen. Keep a staleness
  limit; `GrabitFeedNav` also reads Coinbase's on-chain pause flag for each constituent.
- **Early closes are closed from 17:00.** NYSE's core session ends at 13:00 and its late sessions at
  17:00 on those days. The feeds' own rounds on Base for Fri 27 Nov 2026 show updates after 13:00,
  the last at 14:27 New York, and none later (`fixtures/base-tokenized-stocks/feed-rounds-history.json`).
- **`Extended` is narrower than the feeds' live hours.** It reports closed overnight (20:00 to 04:00)
  although the feeds move: conservative, never open on a frozen feed, and wrong for a rule that
  should run whenever the price is live. Use a `FeedHours` guard for that.
- **Open is not fresh.** The feeds write on a 0.5% move or a 24-hour heartbeat, so `updatedAt` is
  often hours old in session. The adapters' limits are for a feed that has stopped.
- **Timestamps.** The session comes from `block.timestamp`; a sequencer can move it by seconds, which
  matters only at the minute of an open or a close.

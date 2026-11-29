// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";

/// @title GrabitIndicativeNav
/// @notice An INDICATIVE value of a basket of tokenized stocks while the US market is closed, from
///         DEX prices. It is not a NAV and must never be used as one.
///
///         Outside the US session the Coinbase NAV feeds hold their last answer (over a weekend,
///         Friday's) while each token's Aerodrome Slipstream pool keeps trading. For the basket of a
///         GrabitFeedNav (the same feeds, the same units per share) this contract values the units
///         at each constituent's pool, as a time-weighted average price over a fixed window:
///
///             value = Σ floor(unitsWad_i × twapPrice_i / 1e18)        (8 decimals, as GrabitFeedNav)
///
///         It is for display, for quoting bands and for integrators who want a weekend reference.
///         Nothing in Grabit's fund, lending market, desks or pools reads it, and nothing should
///         settle, lend or liquidate on it: a pool price is what the last traders paid in a thin
///         weekend market, the stablecoin is counted at exactly $1, and a patient trader can move a
///         TWAP. `description()` ends " indicative (DEX TWAP)" so no consumer mistakes it.
///
///         No owner, no setters, no pause: the basket, the pools, the window and the bounds are
///         fixed at deployment. A rebalance (a new GrabitFeedNav) is a new deployment.
/// @dev Pools. Each constituent's pool is an Aerodrome Slipstream pool of the token and one
///      stablecoin (for MAG7: the pinned c-token/USDC pools of lib/stocks/pool-prices.ts). Slipstream
///      keeps Uniswap v3's oracle: `observe(uint32[] secondsAgos)` returns tick cumulatives, and
///      `slot0()` returns `(uint160 sqrtPriceX96, int24 tick, uint16 observationIndex,
///      uint16 observationCardinality, uint16 observationCardinalityNext, bool unlocked)`, both read
///      on Base mainnet for the seven pools. The constructor checks that each pool holds exactly the
///      token and the stablecoin and that the pool factory names that pool for them at its tick
///      spacing. Only pools, the factory and feeds are called. No token contract is ever called
///      (the decimals are constructor arguments), so the B20 tokens' code is never executed.
///
///      Price. The average tick over the window is `(tickCumulative(now) − tickCumulative(now −
///      window)) / window`, rounded toward negative infinity as Uniswap's OracleLibrary does. The
///      price at that tick is `1.0001^tick` base units of token1 per base unit of token0 (TickMath),
///      turned into dollars per whole token with 8 decimals, the stablecoin counted as $1.
///
///      Safety. `indicativeStatus()` reports a reason code instead of a value when:
///        - a pool's observations do not reach back over the window (`WindowNotCovered`: its
///          observation cardinality is too low for how often it trades);
///        - a pool's average tick is more than `maxTickDeviation` ticks from its spot tick
///          (`TwapSpotDeviation`: the price moved sharply inside the window, which is also what a
///          manipulation looks like);
///        - the indicative value is more than `maxNavDeviationBps` from the frozen NAV, the same
///          units valued at the feeds' last answers whatever their age (`OutsideNavBand`);
///        - a pool or a feed cannot be read, or a feed's last answer is not positive.
///      The AggregatorV3 reads and `sessionAwareValue()` revert on any of them.
///
///      `sessionAwareValue()` joins the two sources: while the session guard says the US session is
///      open, the official NAV of the GrabitFeedNav (and a revert if it is not Ok: the indicative
///      value never stands in for the NAV in session); while it says closed, the indicative value.
contract GrabitIndicativeNav {
    uint8 public constant decimals = 8;
    uint256 public constant version = 1;
    uint256 private constant WAD = 1e18;
    uint256 private constant BPS = 10_000;

    /// @notice Why `indicativeStatus()` gives no usable value; Ok when it gives one.
    enum Status {
        Ok,
        PoolCallFailed,
        WindowNotCovered,
        TwapSpotDeviation,
        FeedCallFailed,
        NonPositiveAnswer,
        OutsideNavBand
    }

    /// @notice Where `sessionAwareValue()` took its value from.
    enum Source {
        OfficialNav,
        IndicativeTwap
    }

    /// One constituent: its pool, whether the stablecoin is the pool's token0, its feed and its units.
    struct Constituent {
        address pool;
        bool stableIsToken0;
        address feed;
        uint96 unitsWad;
    }

    Constituent[] private constituents;
    /// @notice The GrabitFeedNav whose basket (feeds and units) this values, and whose NAV is the official one.
    IFeedNav public immutable officialNav;
    /// @notice The GrabitSessionGuard around `officialNav`.
    ISessionGuard public immutable guard;
    /// @notice The stablecoin every pool is quoted in, counted as exactly $1.
    address public immutable stable;
    /// @notice The averaging window of the TWAP, in seconds.
    uint32 public immutable twapWindow;
    /// @notice The most the average tick may differ from the spot tick; one tick is 0.01%.
    uint24 public immutable maxTickDeviation;
    /// @notice The band around the frozen NAV the indicative value must stay in, in basis points.
    uint256 public immutable maxNavDeviationBps;
    /// Stablecoin base units per whole token are computed for this many base units of the token …
    uint256 private immutable baseAmount;
    /// … and then divided by this to reach 8 decimals (1 unless the stablecoin has more than 8).
    uint256 private immutable quoteDivisor;
    string private name;

    error InvalidOfficialNav();
    error InvalidGuard();
    error InvalidAddress();
    error InvalidWindow();
    error InvalidBounds();
    error InvalidDecimals();
    error LengthMismatch();
    error WrongPool(uint256 index, address pool);
    error DuplicatePool(address pool);
    error IndexOutOfRange();
    error NoDataPresent();
    error PoolCallFailed(uint256 index, address pool);
    error WindowNotCovered(uint256 index, address pool);
    error TwapSpotDeviation(uint256 index, address pool);
    error FeedCallFailed(uint256 index, address feed);
    error NonPositiveAnswer(uint256 index, address feed);
    error OutsideNavBand(int256 indicative, int256 frozenNav);
    /// @notice The session is open and the official NAV is not Ok; `status` is GrabitFeedNav's own code.
    error OfficialNavUnavailable(uint8 status, uint256 index);

    /// @param officialNav_ The GrabitFeedNav whose feeds and units this values.
    /// @param guard_ The GrabitSessionGuard around it.
    /// @param factory The Slipstream pool factory; it must name each pool for its two tokens and tick spacing.
    /// @param pools Each constituent's pool, in the order of the GrabitFeedNav's constituents.
    /// @param tokens Each constituent's token, in the same order (compared with the pool's; never called).
    /// @param tokenDecimals The tokens' decimals (8 for Coinbase tokenized stocks).
    /// @param stable_ The stablecoin of every pool (USDC).
    /// @param stableDecimals Its decimals (6).
    /// @param twapWindow_ The averaging window in seconds, at least 60.
    /// @param maxTickDeviation_ The most the average tick may differ from the spot tick (100 is about 1%).
    /// @param maxNavDeviationBps_ The band around the frozen NAV in basis points (1,500 is 15%).
    constructor(
        address officialNav_,
        address guard_,
        address factory,
        address[] memory pools,
        address[] memory tokens,
        uint8 tokenDecimals,
        address stable_,
        uint8 stableDecimals,
        uint32 twapWindow_,
        uint24 maxTickDeviation_,
        uint256 maxNavDeviationBps_
    ) {
        if (officialNav_.code.length == 0) revert InvalidOfficialNav();
        if (guard_.code.length == 0 || ISessionGuard(guard_).feed() != officialNav_) revert InvalidGuard();
        if (factory.code.length == 0 || stable_ == address(0)) revert InvalidAddress();
        if (twapWindow_ < 60 || twapWindow_ > 7 days) revert InvalidWindow();
        if (maxTickDeviation_ == 0 || maxNavDeviationBps_ == 0 || maxNavDeviationBps_ >= BPS) revert InvalidBounds();
        if (tokenDecimals > 30 || stableDecimals > 30) revert InvalidDecimals();
        uint256 count = IFeedNav(officialNav_).constituentCount();
        if (pools.length != count || tokens.length != count) revert LengthMismatch();
        for (uint256 i = 0; i < count; ++i) {
            for (uint256 j = 0; j < i; ++j) {
                if (pools[j] == pools[i]) revert DuplicatePool(pools[i]);
            }
            _addConstituent(IFeedNav(officialNav_), ISlipstreamFactory(factory), i, pools[i], tokens[i], stable_);
        }
        officialNav = IFeedNav(officialNav_);
        guard = ISessionGuard(guard_);
        stable = stable_;
        twapWindow = twapWindow_;
        maxTickDeviation = maxTickDeviation_;
        maxNavDeviationBps = maxNavDeviationBps_;
        // Dollars with 8 decimals per whole token = stablecoin base units for 10^tokenDecimals base
        // units of the token, scaled from the stablecoin's decimals to 8.
        baseAmount = stableDecimals <= decimals ? 10 ** (uint256(tokenDecimals) + decimals - stableDecimals) : 10 ** uint256(tokenDecimals);
        quoteDivisor = stableDecimals <= decimals ? 1 : 10 ** (uint256(stableDecimals) - decimals);
        name = string.concat(IFeedNav(officialNav_).description(), " indicative (DEX TWAP)");
        // A pool whose observations cannot cover the window today is a wrong deployment, refused here.
        for (uint256 i = 0; i < count; ++i) {
            (Status status,,,) = _readPool(constituents[i]);
            if (status == Status.PoolCallFailed) revert PoolCallFailed(i, pools[i]);
            if (status == Status.WindowNotCovered) revert WindowNotCovered(i, pools[i]);
        }
    }

    /// Checks one pool against its token, the stablecoin and the factory, and stores it with the
    /// feed and units the GrabitFeedNav holds at the same index.
    function _addConstituent(IFeedNav nav, ISlipstreamFactory factory, uint256 index, address pool, address token, address stable_) private {
        if (pool.code.length == 0 || token == address(0) || token == stable_) revert InvalidAddress();
        address token0 = ISlipstreamPool(pool).token0();
        address token1 = ISlipstreamPool(pool).token1();
        bool stableIsToken0 = token0 == stable_ && token1 == token;
        if (!stableIsToken0 && !(token0 == token && token1 == stable_)) revert WrongPool(index, pool);
        // Only the factory's own pools are registered in it.
        if (factory.getPool(token0, token1, ISlipstreamPool(pool).tickSpacing()) != pool) revert WrongPool(index, pool);
        (address feed, uint256 unitsWad) = nav.constituent(index);
        constituents.push(Constituent({pool: pool, stableIsToken0: stableIsToken0, feed: feed, unitsWad: uint96(unitsWad)}));
    }

    /// @notice The official NAV's description followed by " indicative (DEX TWAP)".
    function description() external view returns (string memory) {
        return name;
    }

    function constituentCount() external view returns (uint256) {
        return constituents.length;
    }

    function constituent(uint256 index)
        external
        view
        returns (address pool, bool stableIsToken0, address feed, uint256 unitsWad)
    {
        if (index >= constituents.length) revert IndexOutOfRange();
        Constituent memory entry = constituents[index];
        return (entry.pool, entry.stableIsToken0, entry.feed, entry.unitsWad);
    }

    /// @notice One constituent's pool now, without reverting: the reason code, the average tick over
    ///         the window, the spot tick and the TWAP price in dollars with 8 decimals per whole token.
    function poolStatus(uint256 index) external view returns (Status status, int24 twapTick, int24 spotTick, uint256 price) {
        if (index >= constituents.length) revert IndexOutOfRange();
        return _readPool(constituents[index]);
    }

    // ---------------------------------------------------------------------------------------------
    // The indicative value

    /// @notice The indicative value without reverting, for UIs and keepers. `status` says why it is
    ///         not usable and `index` which constituent failed (0 for OutsideNavBand, which concerns
    ///         them all). `value` and `frozenNav` are 0 unless every pool and feed could be read; with
    ///         OutsideNavBand they are given, so a caller can show how far apart they are.
    /// @return value Σ units × TWAP price, 8 decimals.
    /// @return frozenNav Σ units × the feeds' last answers whatever their age, 8 decimals.
    /// @return deviationBps (value − frozenNav) / frozenNav in basis points, rounded toward zero.
    function indicativeStatus()
        public
        view
        returns (int256 value, int256 frozenNav, int256 deviationBps, Status status, uint256 index)
    {
        uint256 count = constituents.length;
        uint256 total = 0;
        uint256 frozen = 0;
        for (uint256 i = 0; i < count; ++i) {
            Constituent memory entry = constituents[i];
            (Status poolState,,, uint256 price) = _readPool(entry);
            if (poolState != Status.Ok) return (0, 0, 0, poolState, i);
            (Status feedState, uint256 answer) = _readFeed(entry.feed);
            if (feedState != Status.Ok) return (0, 0, 0, feedState, i);
            // unitsWad < 2^96 and the price and the answer are below 2^128, so neither product
            // overflows and the sums of at most 32 terms cannot exceed int256.
            total += (uint256(entry.unitsWad) * price) / WAD;
            frozen += (uint256(entry.unitsWad) * answer) / WAD;
        }
        value = int256(total);
        frozenNav = int256(frozen);
        if (frozen == 0) return (value, frozenNav, 0, Status.OutsideNavBand, 0);
        deviationBps = ((value - frozenNav) * int256(BPS)) / frozenNav;
        uint256 gap = total > frozen ? total - frozen : frozen - total;
        if (gap * BPS > frozen * maxNavDeviationBps) return (value, frozenNav, deviationBps, Status.OutsideNavBand, 0);
        return (value, frozenNav, deviationBps, Status.Ok, 0);
    }

    /// @notice The indicative value in the AggregatorV3 shape; reverts unless `indicativeStatus()` is Ok.
    ///         The round ID and `updatedAt` are the block's time, `startedAt` the start of the window.
    function latestRoundData()
        public
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        (int256 value, int256 frozenNav,, Status status, uint256 index) = indicativeStatus();
        if (status != Status.Ok) _revertFor(status, index, value, frozenNav);
        roundId = uint80(block.timestamp);
        return (roundId, value, block.timestamp - twapWindow, block.timestamp, roundId);
    }

    /// @notice The latest round only; any other round ID reverts with NoDataPresent.
    function getRoundData(uint80 requestedRoundId)
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        (roundId, answer, startedAt, updatedAt, answeredInRound) = latestRoundData();
        if (requestedRoundId != roundId) revert NoDataPresent();
    }

    // ---------------------------------------------------------------------------------------------
    // Official in session, indicative outside it

    /// @notice The official NAV while the US session is open, the indicative value while it is
    ///         closed, and which one it is. Reverts if the one that applies is not Ok.
    function sessionAwareValue() external view returns (int256 value, Source source, uint256 updatedAt) {
        uint8 officialStatus;
        Status status;
        uint256 index;
        (value, source, updatedAt, officialStatus, status, index) = sessionAwareStatus();
        if (source == Source.OfficialNav) {
            if (officialStatus != 0) revert OfficialNavUnavailable(officialStatus, index);
        } else if (status != Status.Ok) {
            (, int256 frozenNav,,,) = indicativeStatus();
            _revertFor(status, index, value, frozenNav);
        }
    }

    /// @notice The same without reverting. In session `officialStatus` is GrabitFeedNav's own reason
    ///         code (0 is Ok) and `indicative` is Ok; outside it `officialStatus` is 0 and `indicative`
    ///         is this contract's. `index` is the constituent that failed.
    function sessionAwareStatus()
        public
        view
        returns (int256 value, Source source, uint256 updatedAt, uint8 officialStatus, Status indicative, uint256 index)
    {
        if (guard.isSessionOpen()) {
            (value, updatedAt, officialStatus, index,) = officialNav.navStatus();
            return (value, Source.OfficialNav, updatedAt, officialStatus, Status.Ok, index);
        }
        (value,,, indicative, index) = indicativeStatus();
        return (value, Source.IndicativeTwap, block.timestamp, 0, indicative, index);
    }

    // ---------------------------------------------------------------------------------------------
    // Reads

    /// One pool: the average tick over the window, the spot tick and the TWAP price, or why not.
    function _readPool(Constituent memory entry)
        private
        view
        returns (Status status, int24 twapTick, int24 spotTick, uint256 price)
    {
        (bool gotSlot, int256 spot, uint256 observationIndex, uint256 cardinality) = _slot0(entry.pool);
        if (!gotSlot) return (Status.PoolCallFailed, 0, 0, 0);
        spotTick = int24(spot);
        (bool observed, int256 average) = _averageTick(entry.pool);
        if (!observed) {
            return (_covers(entry.pool, observationIndex, cardinality) ? Status.PoolCallFailed : Status.WindowNotCovered, 0, spotTick, 0);
        }
        if (average < TickMath.MIN_TICK || average > TickMath.MAX_TICK) return (Status.PoolCallFailed, 0, spotTick, 0);
        twapTick = int24(average);
        price = _priceAtTick(twapTick, entry.stableIsToken0);
        // A price of nothing, or one no stock has, is a pool this contract cannot value.
        if (price == 0 || price > type(uint128).max) return (Status.PoolCallFailed, twapTick, spotTick, 0);
        int256 gap = average > spot ? average - spot : spot - average;
        if (gap > int256(uint256(maxTickDeviation))) return (Status.TwapSpotDeviation, twapTick, spotTick, price);
        return (Status.Ok, twapTick, spotTick, price);
    }

    /// The pool's spot tick and where its observation ring stands; false when slot0 cannot be read.
    function _slot0(address pool) private view returns (bool ok, int256 spot, uint256 observationIndex, uint256 cardinality) {
        (bool success, bytes memory data) = pool.staticcall(abi.encodeCall(ISlipstreamPool.slot0, ()));
        if (!success || data.length < 192) return (false, 0, 0, 0);
        (, spot, observationIndex, cardinality,,) = abi.decode(data, (uint256, int256, uint256, uint256, uint256, uint256));
        ok = spot >= TickMath.MIN_TICK && spot <= TickMath.MAX_TICK && cardinality != 0;
    }

    /// The average tick over the window from `observe([window, 0])`, rounded toward negative
    /// infinity as Uniswap's OracleLibrary.consult does; false when the pool does not answer.
    function _averageTick(address pool) private view returns (bool ok, int256 average) {
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = twapWindow;
        (bool success, bytes memory data) = pool.staticcall(abi.encodeCall(ISlipstreamPool.observe, (secondsAgos)));
        // Two dynamic arrays of two words each: 2 offsets + 2 × (length + 2 words).
        if (!success || data.length < 256) return (false, 0);
        (int56[] memory tickCumulatives,) = abi.decode(data, (int56[], uint160[]));
        if (tickCumulatives.length != 2) return (false, 0);
        int256 delta = int256(tickCumulatives[1]) - int256(tickCumulatives[0]);
        int256 window = int256(uint256(twapWindow));
        average = delta / window;
        if (delta < 0 && delta % window != 0) --average;
        return (true, average);
    }

    /// Whether the pool's oldest observation is at least a window old, i.e. whether a failed
    /// `observe` was something other than too few observations. An unreadable observation counts as
    /// covered, so the failure is reported as PoolCallFailed.
    function _covers(address pool, uint256 observationIndex, uint256 cardinality) private view returns (bool) {
        // The oldest observation is the one after the newest in the ring, or slot 0 while the ring
        // is not yet full (the slot after the newest is then uninitialised).
        (bool ok, uint256 timestamp, bool initialized) = _observation(pool, (observationIndex + 1) % cardinality);
        if (!ok) return true;
        if (!initialized) {
            (ok, timestamp, initialized) = _observation(pool, 0);
            if (!ok || !initialized) return true;
        }
        return timestamp <= block.timestamp && block.timestamp - timestamp >= twapWindow;
    }

    function _observation(address pool, uint256 index) private view returns (bool ok, uint256 timestamp, bool initialized) {
        (bool success, bytes memory data) = pool.staticcall(abi.encodeCall(ISlipstreamPool.observations, (index)));
        if (!success || data.length < 128) return (false, 0, false);
        uint256 flag;
        (timestamp,,, flag) = abi.decode(data, (uint256, int256, uint256, uint256));
        return (true, timestamp, flag != 0);
    }

    /// Dollars with 8 decimals per whole token at `tick`: 1.0001^tick is base units of token1 per
    /// base unit of token0, the stablecoin counted as $1. The arithmetic of Uniswap's
    /// OracleLibrary.getQuoteAtTick, rounded down.
    function _priceAtTick(int24 tick, bool stableIsToken0) private view returns (uint256) {
        uint256 sqrtPriceX96 = TickMath.getSqrtPriceAtTick(tick);
        uint256 quote;
        if (sqrtPriceX96 <= type(uint128).max) {
            uint256 ratioX192 = sqrtPriceX96 * sqrtPriceX96;
            quote = stableIsToken0 ? FullMath.mulDiv(1 << 192, baseAmount, ratioX192) : FullMath.mulDiv(ratioX192, baseAmount, 1 << 192);
        } else {
            uint256 ratioX128 = FullMath.mulDiv(sqrtPriceX96, sqrtPriceX96, 1 << 64);
            quote = stableIsToken0 ? FullMath.mulDiv(1 << 128, baseAmount, ratioX128) : FullMath.mulDiv(ratioX128, baseAmount, 1 << 128);
        }
        return quote / quoteDivisor;
    }

    /// A feed's last answer, whatever its age: the frozen NAV is what the feeds hold while closed.
    function _readFeed(address feed) private view returns (Status status, uint256 answer) {
        (bool success, bytes memory data) = feed.staticcall(abi.encodeCall(IFeed.latestRoundData, ()));
        if (!success || data.length < 160) return (Status.FeedCallFailed, 0);
        (, int256 feedAnswer,,,) = abi.decode(data, (uint256, int256, uint256, uint256, uint256));
        if (feedAnswer <= 0 || uint256(feedAnswer) > type(uint128).max) return (Status.NonPositiveAnswer, 0);
        return (Status.Ok, uint256(feedAnswer));
    }

    function _revertFor(Status status, uint256 index, int256 value, int256 frozenNav) private view {
        if (status == Status.OutsideNavBand) revert OutsideNavBand(value, frozenNav);
        Constituent memory entry = constituents[index];
        if (status == Status.PoolCallFailed) revert PoolCallFailed(index, entry.pool);
        if (status == Status.WindowNotCovered) revert WindowNotCovered(index, entry.pool);
        if (status == Status.TwapSpotDeviation) revert TwapSpotDeviation(index, entry.pool);
        if (status == Status.FeedCallFailed) revert FeedCallFailed(index, entry.feed);
        revert NonPositiveAnswer(index, entry.feed);
    }
}

/// The reads made of GrabitFeedNav.
interface IFeedNav {
    function description() external view returns (string memory);
    function constituentCount() external view returns (uint256);
    function constituent(uint256 index) external view returns (address feed, uint256 unitsWad);
    function navStatus() external view returns (int256 nav, uint256 oldestUpdatedAt, uint8 status, uint256 index, uint80 roundId);
}

/// The reads made of GrabitSessionGuard.
interface ISessionGuard {
    function feed() external view returns (address);
    function isSessionOpen() external view returns (bool);
}

/// The one read made of a constituent's Chainlink feed.
interface IFeed {
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// An Aerodrome Slipstream pool's oracle reads (Uniswap v3's, with Slipstream's six-field slot0).
interface ISlipstreamPool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function tickSpacing() external view returns (int24);
    function slot0()
        external
        view
        returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, bool unlocked);
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
    function observations(uint256 index)
        external
        view
        returns (uint32 blockTimestamp, int56 tickCumulative, uint160 secondsPerLiquidityCumulativeX128, bool initialized);
}

/// The Slipstream pool factory's lookup, keyed by tick spacing.
interface ISlipstreamFactory {
    function getPool(address tokenA, address tokenB, int24 tickSpacing) external view returns (address);
}

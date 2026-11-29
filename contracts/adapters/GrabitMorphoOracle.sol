// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {GrabitGuardedRead, IGrabitSessionGuardFeed} from "./GrabitGuardedRead.sol";

/// @title GrabitMorphoOracle
/// @notice A Morpho Blue oracle for a tokenized stock (or a basket of them) that knows when the US
///         market is closed. It prices the collateral from a GrabitSessionGuard, the guard wrapped
///         around a Coinbase NAV feed or a GrabitFeedNav basket, and the loan token from an optional
///         Chainlink feed (none: the loan token counts as one unit of the base feed's currency, e.g.
///         USDC at $1 against a USD feed). No owner, no setters: one deployment per market.
/// @dev Interface and scaling. Morpho Blue's `IOracle` (github.com/morpho-org/morpho-blue,
///      src/interfaces/IOracle.sol, commit f8631a2) is one function:
///
///          /// @notice Returns the price of 1 asset of collateral token quoted in 1 asset of loan
///          ///         token, scaled by 1e36.
///          /// @dev It corresponds to the price of 10**(collateral token decimals) assets of
///          ///      collateral token quoted in 10**(loan token decimals) assets of loan token with
///          ///      `36 + loan token decimals - collateral token decimals` decimals of precision.
///          function price() external view returns (uint256);
///
///      The scale factor is the one Morpho's own MorphoChainlinkOracleV2 uses
///      (github.com/morpho-org/morpho-blue-oracles, src/morpho-chainlink/MorphoChainlinkOracleV2.sol,
///      commit 198d2b1) with one base feed, at most one quote feed and no vaults:
///
///          SCALE_FACTOR = 10 ** (36 + quoteTokenDecimals + quoteFeedDecimals
///                                   - baseTokenDecimals - baseFeedDecimals)
///          price        = SCALE_FACTOR * baseAnswer / quoteAnswer        (quoteAnswer = 1 with no quote feed)
///
///      For NVDAc (8 decimals) against USDC (6 decimals) with the Coinbase NVDA feed (8 decimals) and
///      no quote feed: SCALE_FACTOR = 1e26, so a feed answer of 149.61143864 gives
///      price = 14961143864e26 = 1.4961143864e36, i.e. one base unit of NVDAc (1e-8 NVDAc) is worth
///      1.4961143864 base units of USDC (1e-6 USDC), which is $149.61143864 a token.
///
///      What a closed session means for the market. Morpho Blue reads `price()` in `borrow` and
///      `withdrawCollateral` (through `_isHealthy`, only for an account that has debt) and in
///      `liquidate` (Morpho.sol at the same commit). In strict mode this oracle reverts
///      `MarketClosed(state, nextOpen)` while the US session is closed, so on weekends, NYSE
///      holidays, overnight and after an early close those three revert: no new borrowing, no
///      collateral out of an indebted position and no liquidation against a frozen price. That is
///      the point. Supplying, withdrawing supplied liquidity, repaying and adding collateral never
///      read the oracle and keep working, and interest keeps accruing, so a position can go under
///      water while the market is closed and is liquidated at the first price of the next session;
///      choose the LLTV with that gap in mind.
///
///      Last-price mode (constructor flag) serves the feed's last answer while the session is
///      closed instead of reverting; see GrabitGuardedRead.
///
///      Checks on every read (GrabitGuardedRead): a positive base answer, at most `maxBaseAge` old
///      while the session is open, never dated in the future; with a quote feed, a positive answer
///      at most `maxQuoteAge` old at any hour. Morpho's own oracle makes no staleness check; this one
///      fails closed. Pass `type(uint256).max` as a maximum age to leave that check out.
contract GrabitMorphoOracle {
    error InvalidGuard();
    error InvalidQuoteFeed();
    error InvalidDecimals();
    error InvalidMaxAge();

    /// @notice The session guard whose feed prices the collateral (the base asset).
    IGrabitSessionGuardFeed public immutable guard;
    /// @notice The feed that prices the loan token (the quote asset) in the base feed's currency; zero for none.
    IQuoteFeed public immutable quoteFeed;
    uint8 public immutable baseTokenDecimals;
    uint8 public immutable quoteTokenDecimals;
    uint256 public immutable maxBaseAge;
    uint256 public immutable maxQuoteAge;
    /// @notice False: revert MarketClosed while the US session is closed. True: serve the last price.
    bool public immutable serveLastPriceWhileClosed;
    /// @notice 10 ** (36 + quoteTokenDecimals + quoteFeedDecimals - baseTokenDecimals - baseFeedDecimals).
    uint256 public immutable SCALE_FACTOR;

    /// @param guard_ A GrabitSessionGuard around the collateral's price feed.
    /// @param quoteFeed_ The loan token's price feed in the same currency (e.g. Chainlink USDC / USD), or zero.
    /// @param baseTokenDecimals_ The collateral token's decimals (8 for a Coinbase tokenized stock).
    /// @param quoteTokenDecimals_ The loan token's decimals (6 for USDC).
    /// @param maxBaseAge_ The oldest collateral answer accepted while the session is open, in seconds.
    /// @param maxQuoteAge_ The oldest loan-token answer accepted, in seconds; ignored without a quote feed.
    /// @param serveLastPriceWhileClosed_ False for the strict mode, true for the last-price mode.
    constructor(
        address guard_,
        address quoteFeed_,
        uint8 baseTokenDecimals_,
        uint8 quoteTokenDecimals_,
        uint256 maxBaseAge_,
        uint256 maxQuoteAge_,
        bool serveLastPriceWhileClosed_
    ) {
        if (guard_.code.length == 0) revert InvalidGuard();
        if (quoteFeed_ != address(0) && quoteFeed_.code.length == 0) revert InvalidQuoteFeed();
        if (maxBaseAge_ == 0 || (quoteFeed_ != address(0) && maxQuoteAge_ == 0)) revert InvalidMaxAge();
        guard = IGrabitSessionGuardFeed(guard_);
        quoteFeed = IQuoteFeed(quoteFeed_);
        // An address that cannot answer these is not a session guard: the deployment reverts.
        uint256 baseFeedDecimals = IGrabitSessionGuardFeed(guard_).decimals();
        IGrabitSessionGuardFeed(guard_).isSessionOpen();
        uint256 quoteFeedDecimals = quoteFeed_ == address(0) ? 0 : IQuoteFeed(quoteFeed_).decimals();
        uint256 up = 36 + uint256(quoteTokenDecimals_) + quoteFeedDecimals;
        uint256 down = uint256(baseTokenDecimals_) + baseFeedDecimals;
        // 10**77 is the largest power of ten a uint256 holds.
        if (down > up || up - down > 77) revert InvalidDecimals();
        SCALE_FACTOR = 10 ** (up - down);
        baseTokenDecimals = baseTokenDecimals_;
        quoteTokenDecimals = quoteTokenDecimals_;
        maxBaseAge = maxBaseAge_;
        maxQuoteAge = maxQuoteAge_;
        serveLastPriceWhileClosed = serveLastPriceWhileClosed_;
    }

    /// @notice Morpho Blue's `IOracle.price()`: 1 base unit of collateral in base units of the loan
    ///         token, scaled by 1e36. Reverts `MarketClosed` while the US session is closed (strict
    ///         mode), `InvalidPrice` or `StalePrice` on a bad answer.
    function price() external view returns (uint256) {
        (, int256 baseAnswer,,,) = GrabitGuardedRead.latest(guard, maxBaseAge, serveLastPriceWhileClosed);
        // A product past 2**256 reverts (checked arithmetic): the oracle fails closed.
        uint256 scaled = SCALE_FACTOR * uint256(baseAnswer);
        if (address(quoteFeed) == address(0)) return scaled;
        (, int256 quoteAnswer,, uint256 quoteUpdatedAt,) = quoteFeed.latestRoundData();
        if (quoteAnswer <= 0) revert GrabitGuardedRead.InvalidPrice(quoteAnswer);
        if (quoteUpdatedAt > block.timestamp || block.timestamp - quoteUpdatedAt > maxQuoteAge) {
            revert GrabitGuardedRead.StalePrice(quoteUpdatedAt, maxQuoteAge);
        }
        return scaled / uint256(quoteAnswer);
    }

    /// @notice Whether `price()` is being served under an open US session now.
    function isSessionOpen() external view returns (bool) {
        return guard.isSessionOpen();
    }
}

/// The two reads made of the loan token's Chainlink feed.
interface IQuoteFeed {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {GrabitGuardedRead, IGrabitSessionGuardFeed} from "./GrabitGuardedRead.sol";

/// @title GrabitGuardedAggregator
/// @notice A GrabitSessionGuard in the older Chainlink `AggregatorInterface` shape, for price oracles
///         that read `latestAnswer()`. GrabitSessionGuard itself serves `latestRoundData()`,
///         `getRoundData()`, `decimals()`, `description()` and `version()`, which is all a consumer
///         of AggregatorV3Interface needs; it has no `latestAnswer()`, so an Aave-style oracle
///         cannot take it as a source. This adapter adds the AggregatorInterface reads on top.
/// @dev Aave v3's oracle (github.com/aave-dao/aave-v3-origin, src/contracts/misc/AaveOracle.sol,
///      commit 8305565) prices an asset as
///
///          int256 price = source.latestAnswer();
///          if (price > 0) return uint256(price); else return _fallbackOracle.getAssetPrice(asset);
///
///      with `source` an `AggregatorInterface`
///      (src/contracts/dependencies/chainlink/AggregatorInterface.sol: decimals, description,
///      getRoundData, latestRoundData, latestAnswer, latestTimestamp, latestRound, getAnswer,
///      getTimestamp). Two consequences shape this adapter:
///
///      - a source that REVERTS makes `getAssetPrice` revert, so every action that needs the asset's
///        price (borrowing, withdrawing collateral from an indebted account, liquidating) reverts
///        while the US session is closed. That is the strict mode, and the point;
///      - a source that answers zero or less silently hands the asset to the fallback oracle. The
///        adapter therefore never returns a non-positive answer: it reverts `InvalidPrice`.
///
///      Every "latest" read goes through GrabitGuardedRead: `MarketClosed(state, nextOpen)` from the
///      guard while the session is closed (or, with the constructor flag, the feed's last answer),
///      `InvalidPrice` for a non-positive answer, `StalePrice` past `maxAge` while the session is
///      open. Aave's oracle has no staleness check of its own, so `maxAge` is the only one.
///
///      Past rounds (`getRoundData`, `getAnswer`, `getTimestamp`) are the feed's own and are not
///      gated: history is not a current price. As Chainlink's proxies do, `getAnswer` and
///      `getTimestamp` answer 0 for a round that does not exist. The interface's `aggregator()` and
///      its events are not provided; AaveOracle reads neither. No owner, no setters.
contract GrabitGuardedAggregator {
    error InvalidGuard();
    error InvalidMaxAge();

    uint256 public constant version = 1;

    /// @notice The session guard this aggregator serves.
    IGrabitSessionGuardFeed public immutable guard;
    /// @notice The oldest answer served while the session is open, in seconds.
    uint256 public immutable maxAge;
    /// @notice False: revert MarketClosed while the US session is closed. True: serve the last price.
    bool public immutable serveLastPriceWhileClosed;

    constructor(address guard_, uint256 maxAge_, bool serveLastPriceWhileClosed_) {
        if (guard_.code.length == 0) revert InvalidGuard();
        if (maxAge_ == 0) revert InvalidMaxAge();
        guard = IGrabitSessionGuardFeed(guard_);
        maxAge = maxAge_;
        serveLastPriceWhileClosed = serveLastPriceWhileClosed_;
        // An address that cannot answer these is not a session guard: the deployment reverts.
        IGrabitSessionGuardFeed(guard_).decimals();
        IGrabitSessionGuardFeed(guard_).isSessionOpen();
    }

    function decimals() external view returns (uint8) {
        return guard.decimals();
    }

    /// @notice The feed's own description, unchanged.
    function description() external view returns (string memory) {
        return guard.description();
    }

    // ---------------------------------------------------------------------------------------------
    // Latest: gated by the session

    function latestRoundData()
        public
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        return GrabitGuardedRead.latest(guard, maxAge, serveLastPriceWhileClosed);
    }

    /// @notice What an Aave-style oracle reads. Always positive; reverts instead of answering zero.
    function latestAnswer() external view returns (int256 answer) {
        (, answer,,,) = latestRoundData();
    }

    function latestTimestamp() external view returns (uint256 updatedAt) {
        (,,, updatedAt,) = latestRoundData();
    }

    function latestRound() external view returns (uint256) {
        (uint80 roundId,,,,) = latestRoundData();
        return roundId;
    }

    // ---------------------------------------------------------------------------------------------
    // History: the feed's own, not gated

    function getRoundData(uint80 requestedRoundId)
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        return guard.getRoundData(requestedRoundId);
    }

    function getAnswer(uint256 roundId) external view returns (int256) {
        if (roundId > type(uint80).max) return 0;
        try guard.getRoundData(uint80(roundId)) returns (uint80, int256 answer, uint256, uint256, uint80) {
            return answer;
        } catch {
            return 0;
        }
    }

    function getTimestamp(uint256 roundId) external view returns (uint256) {
        if (roundId > type(uint80).max) return 0;
        try guard.getRoundData(uint80(roundId)) returns (uint80, int256, uint256, uint256 updatedAt, uint80) {
            return updatedAt;
        } catch {
            return 0;
        }
    }
}

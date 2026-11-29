// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// The reads of GrabitSessionGuard the adapters use.
interface IGrabitSessionGuardFeed {
    function feed() external view returns (address);
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);
    function isSessionOpen() external view returns (bool);
    function getRoundData(uint80 roundId)
        external
        view
        returns (uint80 roundId_, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
    function latestRoundDataUnchecked()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @title GrabitGuardedRead
/// @notice The one price read both adapters (GrabitMorphoOracle, GrabitGuardedAggregator) make of a
///         GrabitSessionGuard, so they refuse the same things.
/// @dev Strict mode (`serveLastPriceWhileClosed` false): while the US session is closed, the
///      guard's `latestRoundData()`, which reverts `MarketClosed(state, nextOpen)`; the revert
///      reaches the lending protocol unchanged. While open, the answer must be positive and its
///      `updatedAt` at most `maxAge` old.
///
///      Last-price mode (`serveLastPriceWhileClosed` true): while the session is open, the same
///      checks; while it is closed, the guard's unchecked read, i.e. the feed's last answer however
///      old, still refused if it is not positive. A protocol that picks this mode settles against a
///      frozen feed off-hours, which Base's tokenized-stocks docs warn against; it exists for
///      markets that would rather keep liquidations running on the last price than stop them.
library GrabitGuardedRead {
    /// @notice The feed's answer is zero or negative: never passed on, so a consumer cannot fall
    ///         back to another source on it (Aave's oracle does on a non-positive answer).
    error InvalidPrice(int256 answer);
    /// @notice The answer is older than the adapter's limit while the session is open, or dated in the future.
    error StalePrice(uint256 updatedAt, uint256 maxAge);
    /// @notice The session is closed and the guard's strict read did not revert: not a GrabitSessionGuard.
    error SessionClosed();

    function latest(IGrabitSessionGuardFeed guard, uint256 maxAge, bool serveLastPriceWhileClosed)
        internal
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        // isSessionOpen() computes the state alone, so the usual read, in session, pays for neither the
        // next open nor the close.
        bool open = guard.isSessionOpen();
        if (!open && !serveLastPriceWhileClosed) {
            // The guard's strict read reverts MarketClosed(state, nextOpen), which reaches the caller.
            guard.latestRoundData();
            // Not reached with a GrabitSessionGuard: closed and open in one block.
            revert SessionClosed();
        }
        (roundId, answer, startedAt, updatedAt, answeredInRound) = guard.latestRoundDataUnchecked();
        if (answer <= 0) revert InvalidPrice(answer);
        if (updatedAt > block.timestamp) revert StalePrice(updatedAt, maxAge);
        if (open && block.timestamp - updatedAt > maxAge) revert StalePrice(updatedAt, maxAge);
    }
}

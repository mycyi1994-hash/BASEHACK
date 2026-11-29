// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// The two reads of GrabitSessionGuard this example uses.
interface ISessionGuardedFeed {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
    function sessionStatus() external view returns (uint8 state, uint256 nextOpen, uint256 closesAt);
}

/// @title SessionAwareConsumer
/// @notice An example, never deployed: how a protocol on Base values a tokenized-stock position
///         for a settlement or a liquidation only while the US session is open, by reading the price
///         through GrabitSessionGuard's strict `latestRoundData()`. Outside the session that read
///         reverts `MarketClosed(state, nextOpen)`, and the revert reaches the caller unchanged, so a
///         keeper learns why and when to come back. While open, it still applies its own staleness
///         limit, as every Chainlink consumer should.
contract SessionAwareConsumer {
    error StalePrice(uint256 updatedAt);
    error InvalidPrice();

    ISessionGuardedFeed public immutable guard;
    uint256 public immutable maxPriceAge;
    uint256 private immutable scale;

    constructor(address guard_, uint256 maxPriceAge_) {
        guard = ISessionGuardedFeed(guard_);
        maxPriceAge = maxPriceAge_;
        scale = 10 ** guard.decimals();
    }

    /// @notice The value in the feed's quote currency (1e18 = one unit) of `amountWad` whole-token
    ///         units (1e18 = one token), for settling now. Reverts MarketClosed outside the session.
    function settlementValue(uint256 amountWad) external view returns (uint256 valueWad) {
        (, int256 answer,, uint256 updatedAt,) = guard.latestRoundData();
        if (answer <= 0) revert InvalidPrice();
        if (updatedAt > block.timestamp || block.timestamp - updatedAt > maxPriceAge) revert StalePrice(updatedAt);
        return amountWad * uint256(answer) / scale;
    }

    /// @notice Whether a settlement would be taken now, and if not, the session state and next open.
    function canSettle() external view returns (bool open, uint8 state, uint256 nextOpen) {
        (state, nextOpen,) = guard.sessionStatus();
        return (state == 0, state, nextOpen);
    }
}

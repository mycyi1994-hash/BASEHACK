// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface ISessionStatusAt {
    function sessionStatusAt(uint256 timestamp) external pure returns (uint8 state, uint256 nextOpen, uint256 closesAt);
}

/// @title SessionGuardProbe
/// @notice Tests only, never deployed: asks a GrabitSessionGuard about many moments in one call, so
///         the calendar can be compared with the app's over every hour of 2026-2028.
contract SessionGuardProbe {
    function statusMany(address guard, uint256[] calldata timestamps)
        external
        pure
        returns (uint8[] memory states, uint256[] memory nextOpens, uint256[] memory closes)
    {
        states = new uint8[](timestamps.length);
        nextOpens = new uint256[](timestamps.length);
        closes = new uint256[](timestamps.length);
        for (uint256 i = 0; i < timestamps.length; ++i) {
            (states[i], nextOpens[i], closes[i]) = ISessionStatusAt(guard).sessionStatusAt(timestamps[i]);
        }
    }
}

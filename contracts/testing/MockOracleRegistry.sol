// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title MockOracleRegistry
/// @notice For tests only; never deployed. Answers `getOracleParams(token)` as Coinbase's OracleRegistry
///         on Base does (`(uint256 multiplier, bool paused)`, fixtures/base-tokenized-stocks/
///         oracle-registry-source.json), with the multiplier and the pause flag set by the test, and can
///         be made to revert or to answer malformed data like a broken registry.
contract MockOracleRegistry {
    enum Mode {
        Normal,
        Revert,
        ShortAnswer,
        NotABool
    }

    mapping(address token => uint256) public multiplierOf;
    mapping(address token => bool) public pausedOf;
    mapping(address token => bool) public known;
    Mode public mode;

    function setParams(address token, uint256 multiplier, bool paused) external {
        multiplierOf[token] = multiplier;
        pausedOf[token] = paused;
        known[token] = true;
    }

    function setOraclePaused(address token, bool paused) external {
        pausedOf[token] = paused;
    }

    function setMode(Mode value) external {
        mode = value;
    }

    /// Reverts for a token it was never told about, as the real registry does for an address with no
    /// `multiplier()` (USDC and address(0) in oracle-registry-read.json).
    function getOracleParams(address token) external view returns (uint256 multiplier, bool paused) {
        if (mode == Mode.Revert || !known[token]) revert("no multiplier");
        if (mode == Mode.ShortAnswer) {
            assembly {
                mstore(0, 1)
                return(0, 32)
            }
        }
        if (mode == Mode.NotABool) {
            uint256 value = multiplierOf[token];
            assembly {
                mstore(0, value)
                mstore(32, 2)
                return(0, 64)
            }
        }
        return (multiplierOf[token], pausedOf[token]);
    }
}

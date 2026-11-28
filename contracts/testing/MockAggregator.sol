// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title MockAggregator
/// @notice A Chainlink AggregatorV3Interface stand-in for tests only, never deployed: every field of
///         the latest round, the decimals and the description are set directly, and the feed can be
///         made to revert or to answer with a short return value.
contract MockAggregator {
    uint8 public decimals;
    string public description;
    uint80 private roundId;
    int256 private answer;
    uint256 private startedAt;
    uint256 private updatedAt;
    uint80 private answeredInRound;
    bool public reverts;
    bool public malformed;

    constructor(uint8 feedDecimals, string memory feedDescription) {
        decimals = feedDecimals;
        description = feedDescription;
    }

    function setRound(uint80 round, int256 value, uint256 updated, uint80 answeredIn) external {
        roundId = round;
        answer = value;
        startedAt = updated;
        updatedAt = updated;
        answeredInRound = answeredIn;
    }

    /// A new round one higher than the last, answered now.
    function push(int256 value) external {
        roundId += 1;
        answer = value;
        startedAt = block.timestamp;
        updatedAt = block.timestamp;
        answeredInRound = roundId;
    }

    function setDecimals(uint8 feedDecimals) external {
        decimals = feedDecimals;
    }

    function setReverts(bool value) external {
        reverts = value;
    }

    function setMalformed(bool value) external {
        malformed = value;
    }

    function version() external pure returns (uint256) {
        return 4;
    }

    /// Only the latest round is kept; any other round ID reverts, as many proxies do for unknown rounds.
    function getRoundData(uint80 round) external view returns (uint80, int256, uint256, uint256, uint80) {
        require(round == roundId, "MockAggregator: no data");
        return (roundId, answer, startedAt, updatedAt, answeredInRound);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        require(!reverts, "MockAggregator: reverts");
        if (malformed) {
            assembly {
                mstore(0, 1)
                return(0, 32)
            }
        }
        return (roundId, answer, startedAt, updatedAt, answeredInRound);
    }
}

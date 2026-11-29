// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IMorphoOracleLike {
    function price() external view returns (uint256);
}

interface IAggregatorLike {
    function latestAnswer() external view returns (int256);
}

/// @title MorphoMarketProbe
/// @notice Tests only, never deployed: the two places Morpho Blue reads its oracle, with Morpho's
///         own arithmetic (Morpho.sol `_isHealthy` and `liquidate`, morpho-org/morpho-blue commit
///         f8631a2): maxBorrow = collateral × price / 1e36 × lltv / 1e18, both rounded down. A revert
///         of the oracle reaches the caller, as it does in Morpho.
contract MorphoMarketProbe {
    uint256 private constant ORACLE_PRICE_SCALE = 1e36;
    uint256 private constant WAD = 1e18;

    IMorphoOracleLike public immutable oracle;
    uint256 public immutable lltv;

    constructor(address oracle_, uint256 lltv_) {
        oracle = IMorphoOracleLike(oracle_);
        lltv = lltv_;
    }

    /// As Morpho's `_isHealthy`: an account without debt is healthy and the oracle is not read.
    function isHealthy(uint256 collateral, uint256 borrowed) public view returns (bool) {
        if (borrowed == 0) return true;
        uint256 maxBorrow = ((collateral * oracle.price()) / ORACLE_PRICE_SCALE) * lltv / WAD;
        return maxBorrow >= borrowed;
    }

    /// As the check at the top of Morpho's `liquidate`: reads the price, then requires an unhealthy position.
    function canLiquidate(uint256 collateral, uint256 borrowed) external view returns (bool) {
        uint256 collateralPrice = oracle.price();
        uint256 maxBorrow = ((collateral * collateralPrice) / ORACLE_PRICE_SCALE) * lltv / WAD;
        return maxBorrow < borrowed;
    }
}

/// @title AaveOracleProbe
/// @notice Tests only, never deployed: Aave v3's `AaveOracle.getAssetPrice` for one asset
///         (aave-dao/aave-v3-origin commit 8305565): the source's `latestAnswer()` when positive,
///         otherwise the fallback oracle's price. The fallback here answers a fixed number, so a
///         test can see when it was used.
contract AaveOracleProbe {
    IAggregatorLike public immutable source;
    uint256 public immutable fallbackPrice;

    constructor(address source_, uint256 fallbackPrice_) {
        source = IAggregatorLike(source_);
        fallbackPrice = fallbackPrice_;
    }

    function getAssetPrice() external view returns (uint256) {
        int256 price = source.latestAnswer();
        if (price > 0) {
            return uint256(price);
        } else {
            return fallbackPrice;
        }
    }
}

/// @title LatestAnswerFeed
/// @notice Tests only, never deployed: a bare Chainlink-style source with `latestAnswer()`, to show
///         what an Aave-style oracle does with an unguarded feed that answers zero.
contract LatestAnswerFeed {
    int256 public latestAnswer;

    function set(int256 answer) external {
        latestAnswer = answer;
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {GrabitBlackScholes} from "../GrabitBlackScholes.sol";

/// @notice Tests only, never deployed: GrabitBlackScholes with any inputs, one or many in a call.
contract BlackScholesProbe {
    function callPrice(uint256 spot, uint256 strike, uint256 secondsToExpiry, uint256 volatilityWad, uint256 rateWad) external pure returns (uint256) {
        return GrabitBlackScholes.callPrice(spot, strike, secondsToExpiry, volatilityWad, rateWad);
    }

    function callPrices(uint256[] calldata spots, uint256[] calldata strikes, uint256[] calldata times, uint256[] calldata vols, uint256[] calldata rates)
        external
        pure
        returns (uint256[] memory prices)
    {
        prices = new uint256[](spots.length);
        for (uint256 i = 0; i < spots.length; i++) prices[i] = GrabitBlackScholes.callPrice(spots[i], strikes[i], times[i], vols[i], rates[i]);
    }

    function putPrice(uint256 spot, uint256 strike, uint256 secondsToExpiry, uint256 volatilityWad, uint256 rateWad) external pure returns (uint256) {
        return GrabitBlackScholes.putPrice(spot, strike, secondsToExpiry, volatilityWad, rateWad);
    }

    function putPrices(uint256[] calldata spots, uint256[] calldata strikes, uint256[] calldata times, uint256[] calldata vols, uint256[] calldata rates)
        external
        pure
        returns (uint256[] memory prices)
    {
        prices = new uint256[](spots.length);
        for (uint256 i = 0; i < spots.length; i++) prices[i] = GrabitBlackScholes.putPrice(spots[i], strikes[i], times[i], vols[i], rates[i]);
    }

    function normalCdf(int256 x) external pure returns (int256) {
        return GrabitBlackScholes.normalCdf(x);
    }

    function expWad(int256 x) external pure returns (int256) {
        return GrabitBlackScholes.expWad(x);
    }

    function ln(uint256 x) external pure returns (int256) {
        return GrabitBlackScholes.ln(x);
    }

    function sqrt(uint256 x) external pure returns (uint256) {
        return GrabitBlackScholes.sqrt(x);
    }

    /// The gas of one price, for the contract's README.
    function callPriceGas(uint256 spot, uint256 strike, uint256 secondsToExpiry, uint256 volatilityWad, uint256 rateWad) external view returns (uint256 price, uint256 gasUsed) {
        uint256 before = gasleft();
        price = GrabitBlackScholes.callPrice(spot, strike, secondsToExpiry, volatilityWad, rateWad);
        gasUsed = before - gasleft();
    }

    /// The gas of one put price.
    function putPriceGas(uint256 spot, uint256 strike, uint256 secondsToExpiry, uint256 volatilityWad, uint256 rateWad) external view returns (uint256 price, uint256 gasUsed) {
        uint256 before = gasleft();
        price = GrabitBlackScholes.putPrice(spot, strike, secondsToExpiry, volatilityWad, rateWad);
        gasUsed = before - gasleft();
    }
}

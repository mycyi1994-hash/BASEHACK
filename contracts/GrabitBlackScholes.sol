// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title GrabitBlackScholes
/// @notice The Black–Scholes price of a European call or put in 18-decimal fixed point, for the
///         covered call desk (GrabitCallDesk) and the cash-secured put desk (GrabitPutDesk). It is the
///         same formula as the app's `lib/calls/black-scholes.ts`, step for step, so a browser
///         recomputes every premium either desk charges:
///
///             C = S·N(d1) − K·e^(−rT)·N(d2),  d1 = (ln(S/K) + (r + σ²/2)·T) / (σ·√T),  d2 = d1 − σ·√T
///             P = K·e^(−rT)·N(−d2) − S·N(−d1)
///
///         with N the standard normal distribution, approximated by Abramowitz and Stegun 26.2.17
///         (absolute error below 7.5e-8, the approximation the app uses too).
/// @dev Spot, strike and the result are in micros (6 decimals, like dUSD); volatility and rate are a
///      year, scaled by 1e18; time is in seconds over a 365-day year. Every intermediate is an
///      18-decimal fixed-point number: ln by its atanh series after taking out powers of two, exp by
///      its Taylor series after taking out multiples of ln 2, the square root by Newton's method.
///      Each is exact to a few units of 1e-18, far inside the CDF's own 7.5e-8; the tests compare
///      the result with the app's double-precision function over a grid of inputs.
library GrabitBlackScholes {
    int256 internal constant WAD = 1e18;
    uint256 internal constant YEAR = 365 days;

    int256 private constant LN2 = 693_147_180_559_945_309;
    int256 private constant SQRT_2PI = 2_506_628_274_631_000_502;
    // Abramowitz and Stegun 26.2.17.
    int256 private constant P = 231_641_900_000_000_000;
    int256 private constant B1 = 319_381_530_000_000_000;
    int256 private constant B2 = -356_563_782_000_000_000;
    int256 private constant B3 = 1_781_477_937_000_000_000;
    int256 private constant B4 = -1_821_255_978_000_000_000;
    int256 private constant B5 = 1_330_274_429_000_000_000;
    /// Beyond 40 standard deviations e^(−x²/2) is far below 1e-18.
    int256 private constant CDF_LIMIT = 40e18;
    /// e^x for x below this is under 1e-18.
    int256 private constant EXP_FLOOR = -42e18;

    error InvalidInput();

    /// @notice The price of a call on one unit, in micros, rounded down. At expiry, or with no
    ///         volatility, it is what the call pays: max(S − K, 0).
    function callPrice(uint256 spotMicros, uint256 strikeMicros, uint256 secondsToExpiry, uint256 volatilityWad, uint256 rateWad)
        internal
        pure
        returns (uint256)
    {
        if (spotMicros == 0 || strikeMicros == 0) revert InvalidInput();
        // Bounds that keep every product below far inside int256: prices up to 10^12 dollars,
        // a volatility of up to 1,000% and a rate of up to 100% a year, up to 10 years.
        if (spotMicros > 1e18 || strikeMicros > 1e18 || volatilityWad > 10e18 || rateWad > 1e18 || secondsToExpiry > 10 * YEAR) revert InvalidInput();
        uint256 intrinsic = spotMicros > strikeMicros ? spotMicros - strikeMicros : 0;
        if (secondsToExpiry == 0 || volatilityWad == 0) return intrinsic;

        int256 yearsWad = int256(secondsToExpiry * uint256(WAD) / YEAR);
        int256 sigmaRootT = int256(volatilityWad) * int256(sqrt(uint256(yearsWad) * uint256(WAD))) / WAD;
        if (sigmaRootT == 0) return intrinsic;
        int256 d1 = _d1(ln(spotMicros * uint256(WAD) / strikeMicros), yearsWad, int256(volatilityWad), int256(rateWad), sigmaRootT);
        int256 discount = expWad(-(int256(rateWad) * yearsWad / WAD));
        int256 value = (int256(spotMicros) * normalCdf(d1) * WAD - int256(strikeMicros) * discount * normalCdf(d1 - sigmaRootT)) / (WAD * WAD);
        return value > 0 ? uint256(value) : 0;
    }

    /// @notice The price of a put on one unit, in micros, rounded down: P = K·e^(−rT)·N(−d2) − S·N(−d1),
    ///         computed directly rather than through put–call parity, so no difference of two large
    ///         terms loses the small price of a far out-of-the-money put. At expiry, or with no
    ///         volatility, it is what the put pays: max(K − S, 0).
    function putPrice(uint256 spotMicros, uint256 strikeMicros, uint256 secondsToExpiry, uint256 volatilityWad, uint256 rateWad)
        internal
        pure
        returns (uint256)
    {
        if (spotMicros == 0 || strikeMicros == 0) revert InvalidInput();
        // The same bounds as callPrice.
        if (spotMicros > 1e18 || strikeMicros > 1e18 || volatilityWad > 10e18 || rateWad > 1e18 || secondsToExpiry > 10 * YEAR) revert InvalidInput();
        uint256 intrinsic = strikeMicros > spotMicros ? strikeMicros - spotMicros : 0;
        if (secondsToExpiry == 0 || volatilityWad == 0) return intrinsic;

        int256 yearsWad = int256(secondsToExpiry * uint256(WAD) / YEAR);
        int256 sigmaRootT = int256(volatilityWad) * int256(sqrt(uint256(yearsWad) * uint256(WAD))) / WAD;
        if (sigmaRootT == 0) return intrinsic;
        int256 d1 = _d1(ln(spotMicros * uint256(WAD) / strikeMicros), yearsWad, int256(volatilityWad), int256(rateWad), sigmaRootT);
        int256 discount = expWad(-(int256(rateWad) * yearsWad / WAD));
        int256 value = (int256(strikeMicros) * discount * normalCdf(sigmaRootT - d1) - int256(spotMicros) * normalCdf(-d1) * WAD) / (WAD * WAD);
        return value > 0 ? uint256(value) : 0;
    }

    /// d1 = (ln(S/K) + (r + σ²/2)·T) / (σ·√T).
    function _d1(int256 logMoneyness, int256 yearsWad, int256 sigma, int256 rate, int256 sigmaRootT) private pure returns (int256) {
        int256 drift = (rate + sigma * sigma / WAD / 2) * yearsWad / WAD;
        return (logMoneyness + drift) * WAD / sigmaRootT;
    }

    /// @notice The standard normal distribution at `x`, both scaled by 1e18 (Abramowitz and Stegun 26.2.17).
    function normalCdf(int256 x) internal pure returns (int256) {
        int256 ax = x < 0 ? -x : x;
        if (ax > CDF_LIMIT) return x > 0 ? WAD : int256(0);
        int256 t = WAD * WAD / (WAD + P * ax / WAD);
        int256 density = expWad(-(ax * ax / WAD / 2)) * WAD / SQRT_2PI;
        int256 poly = B5;
        poly = B4 + t * poly / WAD;
        poly = B3 + t * poly / WAD;
        poly = B2 + t * poly / WAD;
        poly = B1 + t * poly / WAD;
        poly = t * poly / WAD;
        int256 tail = density * poly / WAD;
        return x >= 0 ? WAD - tail : tail;
    }

    /// @notice e^x for x ≤ 0 (callers here only need those), both scaled by 1e18.
    function expWad(int256 x) internal pure returns (int256) {
        if (x > 0) revert InvalidInput();
        if (x < EXP_FLOOR) return 0;
        // x = k·ln 2 + r with r in [0, ln 2) and k ≤ 0, so e^x = e^r / 2^(−k).
        int256 k = -((-x + LN2 - 1) / LN2);
        int256 r = x - k * LN2;
        int256 sum = WAD;
        int256 term = WAD;
        // 0 ≤ r < ln 2 and every term is below 1e18, so nothing here can overflow.
        unchecked {
            for (int256 n = 1; n < 40; n++) {
                term = term * r / WAD / n;
                if (term == 0) break;
                sum += term;
            }
        }
        return sum >> uint256(-k);
    }

    /// @notice The natural logarithm of x > 0, both scaled by 1e18.
    function ln(uint256 x) internal pure returns (int256) {
        if (x == 0) revert InvalidInput();
        int256 k = 0;
        uint256 two = 2 * uint256(WAD);
        // m = x / 2^k in [1, 2).
        while (x >= two) {
            x >>= 1;
            k += 1;
        }
        while (x < uint256(WAD)) {
            x <<= 1;
            k -= 1;
        }
        // ln m = 2·atanh(z), z = (m − 1)/(m + 1) in [0, 1/3): z + z³/3 + z⁵/5 + …
        int256 z = (int256(x) - WAD) * WAD / (int256(x) + WAD);
        int256 z2 = z * z / WAD;
        int256 term = z;
        int256 sum = z;
        // 0 ≤ z < 1/3, so every term is smaller than the one before it.
        unchecked {
            for (int256 n = 3; n < 80; n += 2) {
                term = term * z2 / WAD;
                if (term == 0) break;
                sum += term / n;
            }
        }
        return k * LN2 + 2 * sum;
    }

    /// @notice The integer square root, rounded down (Newton's method from a power-of-two guess).
    function sqrt(uint256 a) internal pure returns (uint256) {
        if (a == 0) return 0;
        uint256 guess = 1;
        uint256 rest = a;
        if (rest >> 128 > 0) { rest >>= 128; guess <<= 64; }
        if (rest >> 64 > 0) { rest >>= 64; guess <<= 32; }
        if (rest >> 32 > 0) { rest >>= 32; guess <<= 16; }
        if (rest >> 16 > 0) { rest >>= 16; guess <<= 8; }
        if (rest >> 8 > 0) { rest >>= 8; guess <<= 4; }
        if (rest >> 4 > 0) { rest >>= 4; guess <<= 2; }
        if (rest >> 2 > 0) { guess <<= 1; }
        for (uint256 i = 0; i < 7; i++) guess = (guess + a / guess) >> 1;
        uint256 other = a / guess;
        return guess < other ? guess : other;
    }
}

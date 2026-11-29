// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title MockSlipstreamPool
/// @notice An Aerodrome Slipstream pool's oracle reads for tests only, never deployed: the tokens,
///         the tick spacing, a six-field `slot0()`, `observe()` answering two settable tick
///         cumulatives (or reverting "OLD" when the window is not covered) and `observations()`
///         with a settable oldest timestamp. It holds nothing and trades nothing.
contract MockSlipstreamPool {
    address public immutable token0;
    address public immutable token1;
    int24 public immutable tickSpacing;

    int24 private spotTick;
    uint16 private observationIndex;
    uint16 private cardinality = 2;
    int56 private olderCumulative;
    int56 private newerCumulative;
    uint32 private oldestTimestamp;
    bool private oldestInitialized = true;
    bool public slotReverts;
    bool public observeReverts;
    bool public observationsRevert;

    constructor(address token0_, address token1_, int24 tickSpacing_) {
        token0 = token0_;
        token1 = token1_;
        tickSpacing = tickSpacing_;
    }

    /// The spot tick, and an average tick held over any window (cumulatives 0 and tick × window).
    function setTicks(int24 spot, int24 average, uint32 window) external {
        spotTick = spot;
        olderCumulative = 0;
        newerCumulative = int56(average) * int56(uint56(window));
    }

    function setCumulatives(int56 older, int56 newer) external {
        olderCumulative = older;
        newerCumulative = newer;
    }

    function setSpot(int24 spot) external {
        spotTick = spot;
    }

    function setObservations(uint16 index, uint16 cardinality_, uint32 oldest, bool initialized) external {
        observationIndex = index;
        cardinality = cardinality_;
        oldestTimestamp = oldest;
        oldestInitialized = initialized;
    }

    function setReverts(bool slot, bool observe_, bool observations_) external {
        slotReverts = slot;
        observeReverts = observe_;
        observationsRevert = observations_;
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, bool) {
        require(!slotReverts, "MockSlipstreamPool: slot0");
        return (0, spotTick, observationIndex, cardinality, cardinality, true);
    }

    function observe(uint32[] calldata secondsAgos) external view returns (int56[] memory tickCumulatives, uint160[] memory liquidityCumulatives) {
        // As Uniswap v3's Oracle.observe: a time before the oldest observation reverts "OLD".
        require(!observeReverts, "OLD");
        tickCumulatives = new int56[](secondsAgos.length);
        liquidityCumulatives = new uint160[](secondsAgos.length);
        if (secondsAgos.length == 2) {
            tickCumulatives[0] = olderCumulative;
            tickCumulatives[1] = newerCumulative;
        }
    }

    /// Slot 0 and the slot after the newest answer the oldest observation; any other slot is empty.
    function observations(uint256 index) external view returns (uint32, int56, uint160, bool) {
        require(!observationsRevert, "MockSlipstreamPool: observations");
        if (index == (uint256(observationIndex) + 1) % cardinality) return (oldestTimestamp, 0, 0, oldestInitialized);
        if (index == 0) return (oldestTimestamp, 0, 0, true);
        return (0, 0, 0, false);
    }
}

/// @title MockSlipstreamFactory
/// @notice The pool factory's lookup for tests only: `getPool` answers what `register` stored.
contract MockSlipstreamFactory {
    mapping(bytes32 => address) private pools;

    function register(address pool) external {
        MockSlipstreamPool target = MockSlipstreamPool(pool);
        pools[keccak256(abi.encode(target.token0(), target.token1(), target.tickSpacing()))] = pool;
    }

    function getPool(address tokenA, address tokenB, int24 tickSpacing) external view returns (address) {
        return pools[keccak256(abi.encode(tokenA, tokenB, tickSpacing))];
    }
}

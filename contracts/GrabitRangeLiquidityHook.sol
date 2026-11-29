// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPoint96} from "@uniswap/v4-core/src/libraries/FixedPoint96.sol";
import {FixedPoint128} from "@uniswap/v4-core/src/libraries/FixedPoint128.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

interface IRangeNavFeed {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

interface IRangePoolToken {
    function decimals() external view returns (uint8);
}

/// The one read the hook makes of a GrabitSessionGuard.
interface IRangeSessionGuard {
    function isSessionOpen() external view returns (bool);
}

/// @title GrabitRangeLiquidityHook
/// @notice A Uniswap v4 pool for a real-world-asset token against a dollar token in which every
///         liquidity provider holds positions of their own, shaped as Meteora shapes them: a run of
///         equal-width bins either side of the pool's price, the dollar token in the bins below it
///         and the asset in the bins above, spread evenly (Spot), heaviest next to the price (Curve)
///         or heaviest at the far ends (Bid-Ask). On Base Sepolia: MAG7 against dUSD, priced by
///         GrabitNavFeed.
///
///         The NAV guards the pool rather than moving it. Positions open only while the pool's price
///         is within OPEN_TICKS of the NAV, so a moved price cannot place someone's bins; swaps need
///         a NAV at most MAX_NAV_AGE old and pay a fee that rises from MIN_FEE at a fresh NAV to
///         MAX_FEE at that age; and no swap may leave the price more than BAND_TICKS from the NAV.
///         Arbitrage through the fund (GrabitRangeArbitrage) brings the price back to the NAV.
///
///         With a session guard (GrabitSessionGuard, optional, fixed at deployment) the pool knows
///         when the US market is closed and the NAV frozen, and keeps trading on the last record for
///         up to MAX_CLOSED_NAV_AGE: a swap that moves the price away from that NAV pays a
///         closed-market fee rising from CLOSED_MIN_FEE at the record to CLOSED_MAX_FEE after
///         CLOSED_FEE_RAMP, while a swap back toward it pays MIN_FEE and may not go past it. Positions
///         open and close as usual. Without a guard (address zero) the pool behaves as above at
///         every hour.
/// @dev Pool: the two tokens sorted by address, a dynamic fee and TICK_SPACING, with this hook, opened
///      at the NAV in the constructor. The pool manager does not call a hook back for its own calls;
///      the hook refuses every other pool and all liquidity it does not add itself. Each position's
///      liquidity sits in the pool manager under this hook with the position's id as its salt, so
///      positions never share fees. Closing pays the position's tokens and fees to its owner at any
///      NAV, stale or missing. No owner, no pause, nothing to configure.
contract GrabitRangeLiquidityHook is IHooks, IUnlockCallback {
    using StateLibrary for IPoolManager;

    enum Shape {
        Spot,
        Curve,
        BidAsk,
        /// @notice Every bin's share set by the provider (openCustom).
        Custom
    }

    struct Position {
        address owner;
        Shape shape;
        /// @notice The lower tick of the tick-spacing interval the price was in at opening; bins
        ///         below end at it, bins above start one spacing over it.
        int24 center;
        int24 binTicks;
        uint8 binsBelow;
        uint8 binsAbove;
        bool open;
    }

    enum Action {
        Open,
        Close
    }

    int24 public constant TICK_SPACING = 10;
    /// @notice Bins are 10 to 500 ticks wide (0.1% to about 5%), in whole tick spacings.
    int24 public constant MAX_BIN_TICKS = 500;
    /// @notice At most this many bins on each side.
    uint8 public constant MAX_BINS = 20;
    /// @notice Positions open only with the price at most this many ticks from the NAV (≈ 1%).
    int24 public constant OPEN_TICKS = 100;
    /// @notice No swap may leave the price more than this many ticks from the NAV (≈ 5%).
    int24 public constant BAND_TICKS = 500;
    uint24 public constant MIN_FEE = 3_000;
    uint24 public constant MAX_FEE = 10_000;
    uint256 public constant MAX_NAV_AGE = 1 hours;
    uint256 public constant CLOCK_TOLERANCE = 60;
    /// @notice With a session guard, while the US market is closed: the fee of a swap that moves the
    ///         price away from the NAV, from CLOSED_MIN_FEE (1%) at the record rising linearly to
    ///         CLOSED_MAX_FEE (5%) after CLOSED_FEE_RAMP, and the oldest record the pool may then use.
    ///         The longest closure of the calendar (an early close, a holiday and a weekend) is 83 hours.
    uint24 public constant CLOSED_MIN_FEE = 10_000;
    uint24 public constant CLOSED_MAX_FEE = 50_000;
    uint256 public constant CLOSED_FEE_RAMP = 24 hours;
    uint256 public constant MAX_CLOSED_NAV_AGE = 4 days;
    /// Transient slot holding the NAV price a closed-market swap toward the NAV may not pass, from
    /// beforeSwap to afterSwap: keccak256("grabit.range-hook.toward-nav").
    uint256 private constant TOWARD_NAV_SLOT = 0x449cfa08dc9a1fbcad4f622e04496693ab3a3468216d3d63e6eac3231f5f9358;

    IPoolManager public immutable poolManager;
    IRangeNavFeed public immutable navFeed;
    /// @notice The US session calendar the pool follows; address zero for none (every hour counts as open).
    IRangeSessionGuard public immutable sessionGuard;
    address public immutable asset;
    address public immutable dollar;
    Currency public immutable currency0;
    Currency public immutable currency1;
    bool public immutable assetIsCurrency0;
    PoolId public immutable poolId;
    uint256 private immutable navUnit;
    uint256 private immutable dollarUnit;

    uint256 public nextPositionId = 1;
    mapping(uint256 => Position) public positions;
    mapping(uint256 => uint128[]) private _liquidity;
    mapping(address => uint256[]) private _positionsOf;
    uint256 private _locked = 1;

    event PositionOpened(
        uint256 indexed id,
        address indexed owner,
        Shape shape,
        int24 center,
        int24 binTicks,
        uint8 binsBelow,
        uint8 binsAbove,
        uint256 amount0,
        uint256 amount1
    );
    event PositionClosed(uint256 indexed id, address indexed owner, uint256 amount0, uint256 amount1);

    error NotPoolManager();
    error HookNotImplemented();
    error PoolOpenedByHook();
    error LiquidityThroughHook();
    error InvalidAddress();
    error InvalidToken();
    error InvalidShape();
    error InvalidAmount();
    error NotOwner();
    error PositionClosedAlready();
    error Expired();
    error SlippageExceeded();
    error PriceAwayFromNav(int24 tick, int24 navTick);
    error PriceOutsideLimit(int24 tick, int24 minTick, int24 maxTick);
    error NavUnavailable();
    error NavTooOld(uint256 updatedAt);
    error NavInFuture(uint256 updatedAt);
    error NavOutOfRange();
    error OutsideBand(int24 tick, int24 navTick);
    error CrossedNav();
    error TransferFailed();
    error Reentrancy();

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        _;
    }

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    modifier beforeDeadline(uint256 deadline) {
        if (block.timestamp > deadline) revert Expired();
        _;
    }

    /// @dev Deploy at an address whose low bits carry exactly these permissions (a CREATE2 salt).
    ///      `guard` is a GrabitSessionGuard, or address zero for a pool without a session.
    constructor(address manager, address assetToken, address dollarToken, address feed, address guard) {
        if (manager == address(0) || feed == address(0)) revert InvalidAddress();
        if (assetToken == address(0) || dollarToken == address(0) || assetToken == dollarToken) revert InvalidAddress();
        Hooks.validateHookPermissions(
            IHooks(address(this)),
            Hooks.Permissions({
                beforeInitialize: true,
                afterInitialize: false,
                beforeAddLiquidity: true,
                afterAddLiquidity: false,
                beforeRemoveLiquidity: false,
                afterRemoveLiquidity: false,
                beforeSwap: true,
                afterSwap: true,
                beforeDonate: false,
                afterDonate: false,
                beforeSwapReturnDelta: false,
                afterSwapReturnDelta: false,
                afterAddLiquidityReturnDelta: false,
                afterRemoveLiquidityReturnDelta: false
            })
        );
        uint256 dollarDecimals = IRangePoolToken(dollarToken).decimals();
        uint256 priceDecimals = uint256(IRangeNavFeed(feed).decimals()) + IRangePoolToken(assetToken).decimals();
        if (dollarDecimals < 6 || dollarDecimals > 18 || priceDecimals > 36) revert InvalidToken();

        // A guard that cannot answer isSessionOpen() is not one.
        if (guard != address(0)) {
            if (guard.code.length == 0) revert InvalidAddress();
            IRangeSessionGuard(guard).isSessionOpen();
        }

        poolManager = IPoolManager(manager);
        navFeed = IRangeNavFeed(feed);
        sessionGuard = IRangeSessionGuard(guard);
        asset = assetToken;
        dollar = dollarToken;
        bool assetFirst = assetToken < dollarToken;
        assetIsCurrency0 = assetFirst;
        currency0 = Currency.wrap(assetFirst ? assetToken : dollarToken);
        currency1 = Currency.wrap(assetFirst ? dollarToken : assetToken);
        dollarUnit = 10 ** dollarDecimals;
        navUnit = 10 ** priceDecimals;

        PoolKey memory key = poolKey();
        poolId = key.toId();
        (uint160 sqrtPriceX96, , ) = _nav();
        poolManager.initialize(key, sqrtPriceX96);
    }

    // ---- Liquidity providers ----

    /// @notice Opens a position for the caller: `binsBelow` bins of `binTicks` ticks below the
    ///         price, funded with up to `amount1` of currency1, and `binsAbove` above it, funded with
    ///         up to `amount0` of currency0 (both approved to this contract), each side spread by
    ///         `shape`. The interval the price is in is left out, so every bin holds one token. Needs
    ///         a NAV at most MAX_NAV_AGE old and the price within OPEN_TICKS of it. The bins are placed
    ///         around the price when the position opens, so the caller also bounds that price: the
    ///         pool's tick must be within [minTick, maxTick], or a price moved before the transaction
    ///         is mined (by anyone, within the NAV's band) cannot place the bins elsewhere. Takes only
    ///         what the bins use, which is at most the amounts given; PositionOpened records it.
    function open(
        Shape shape,
        int24 binTicks,
        uint8 binsBelow,
        uint8 binsAbove,
        uint256 amount0,
        uint256 amount1,
        int24 minTick,
        int24 maxTick,
        uint256 deadline
    ) external nonReentrant beforeDeadline(deadline) returns (uint256 id) {
        if (shape == Shape.Custom) revert InvalidShape();
        _checkShape(binTicks, binsBelow, binsAbove, amount0, amount1);
        Position memory position = Position(msg.sender, shape, 0, binTicks, binsBelow, binsAbove, true);
        id = _openWith(position, _presetWeights(shape, binsBelow, binsAbove), amount0, amount1, minTick, maxTick);
    }

    /// @notice Opens a position whose bins the caller weighs one by one: `weights` holds a weight for
    ///         every bin, lowest first (the `binsBelow` bins below the price, then the `binsAbove`
    ///         above it), and each side's amount is shared in proportion to them. A bin of weight 0 is
    ///         left empty, and each side with bins needs some weight. Otherwise as open().
    function openCustom(
        int24 binTicks,
        uint8 binsBelow,
        uint8 binsAbove,
        uint16[] calldata weights,
        uint256 amount0,
        uint256 amount1,
        int24 minTick,
        int24 maxTick,
        uint256 deadline
    ) external nonReentrant beforeDeadline(deadline) returns (uint256 id) {
        _checkShape(binTicks, binsBelow, binsAbove, amount0, amount1);
        if (weights.length != uint256(binsBelow) + binsAbove) revert InvalidShape();
        Position memory position = Position(msg.sender, Shape.Custom, 0, binTicks, binsBelow, binsAbove, true);
        id = _openWith(position, weights, amount0, amount1, minTick, maxTick);
    }

    function _openWith(Position memory position, uint16[] memory weights, uint256 amount0, uint256 amount1, int24 minTick, int24 maxTick)
        private
        returns (uint256 id)
    {
        (uint256 below, uint256 above) = _sides(weights, position.binsBelow);
        if ((position.binsBelow > 0 && below == 0) || (position.binsAbove > 0 && above == 0)) revert InvalidShape();
        (, int24 tick, , ) = poolManager.getSlot0(poolId);
        if (tick < minTick || tick > maxTick) revert PriceOutsideLimit(tick, minTick, maxTick);
        id = abi.decode(poolManager.unlock(abi.encode(Action.Open, abi.encode(position, amount0, amount1, weights))), (uint256));
    }

    function _checkShape(int24 binTicks, uint8 binsBelow, uint8 binsAbove, uint256 amount0, uint256 amount1) private pure {
        if (binTicks < TICK_SPACING || binTicks > MAX_BIN_TICKS || binTicks % TICK_SPACING != 0) revert InvalidShape();
        if (binsBelow > MAX_BINS || binsAbove > MAX_BINS || (binsBelow == 0 && binsAbove == 0)) revert InvalidShape();
        if ((binsBelow > 0) != (amount1 > 0) || (binsAbove > 0) != (amount0 > 0)) revert InvalidAmount();
    }

    /// @dev A preset shape's weight for every bin, lowest first, by its distance from the price (1 for
    ///      the nearest): 1 each for Spot, the nearest heaviest for Curve, the farthest for Bid-Ask.
    function _presetWeights(Shape shape, uint8 binsBelow, uint8 binsAbove) private pure returns (uint16[] memory weights) {
        weights = new uint16[](uint256(binsBelow) + binsAbove);
        for (uint256 index = 0; index < weights.length; index++) {
            bool below = index < binsBelow;
            uint256 count = below ? binsBelow : binsAbove;
            uint256 distance = below ? binsBelow - index : index - binsBelow + 1;
            weights[index] = uint16(shape == Shape.Spot ? 1 : shape == Shape.Curve ? count + 1 - distance : distance);
        }
    }

    /// @dev Each side's total weight: the first `binsBelow` weights, then the rest.
    function _sides(uint16[] memory weights, uint8 binsBelow) private pure returns (uint256 below, uint256 above) {
        for (uint256 index = 0; index < weights.length; index++) {
            if (index < binsBelow) below += weights[index];
            else above += weights[index];
        }
    }

    /// @notice Closes the caller's position `id`: removes every bin's liquidity and pays its tokens and
    ///         fees to the caller, at any NAV.
    function close(uint256 id, uint256 amount0Min, uint256 amount1Min, uint256 deadline)
        external
        nonReentrant
        beforeDeadline(deadline)
        returns (uint256 amount0, uint256 amount1)
    {
        Position memory position = positions[id];
        if (position.owner != msg.sender) revert NotOwner();
        if (!position.open) revert PositionClosedAlready();
        (amount0, amount1) = abi.decode(poolManager.unlock(abi.encode(Action.Close, abi.encode(id))), (uint256, uint256));
        if (amount0 < amount0Min || amount1 < amount1Min) revert SlippageExceeded();
    }

    function unlockCallback(bytes calldata data) external onlyPoolManager returns (bytes memory) {
        (Action action, bytes memory body) = abi.decode(data, (Action, bytes));
        if (action == Action.Open) return _open(body);
        uint256 id = abi.decode(body, (uint256));
        (uint256 amount0, uint256 amount1) = _close(id);
        return abi.encode(amount0, amount1);
    }

    // ---- Hook callbacks ----

    function beforeInitialize(address, PoolKey calldata, uint160) external pure returns (bytes4) {
        revert PoolOpenedByHook();
    }

    /// @dev Only the hook adds liquidity, and the pool manager does not call it back for its own calls.
    function beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert LiquidityThroughHook();
    }

    /// @dev Needs a NAV at most MAX_NAV_AGE old (MAX_CLOSED_NAV_AGE while the market is closed) and
    ///      sets the fee: for the NAV's age while the market is open; while it is closed, MIN_FEE
    ///      toward the NAV (afterSwap then checks that the swap stops at it) or the closed-market fee
    ///      away from it.
    function beforeSwap(address, PoolKey calldata, SwapParams calldata params, bytes calldata)
        external
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        (uint24 fee, uint160 towardSqrt) = _swapFee(params.zeroForOne);
        if (towardSqrt != 0) {
            assembly ("memory-safe") {
                tstore(TOWARD_NAV_SLOT, towardSqrt)
            }
        }
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, fee | LPFeeLibrary.OVERRIDE_FEE_FLAG);
    }

    /// @dev No swap may leave the price more than BAND_TICKS from the NAV, and a closed-market swap
    ///      that paid MIN_FEE toward the NAV may not end past it. beforeSwap checked the NAV's age in
    ///      this same block.
    function afterSwap(address, PoolKey calldata, SwapParams calldata params, BalanceDelta, bytes calldata)
        external
        onlyPoolManager
        returns (bytes4, int128)
    {
        (uint160 sqrtPriceX96, int24 tick, , ) = poolManager.getSlot0(poolId);
        (uint160 navSqrt, , ) = _navWithin(type(uint256).max);
        int24 navTick = TickMath.getTickAtSqrtPrice(navSqrt);
        if (tick > navTick + BAND_TICKS || tick < navTick - BAND_TICKS) revert OutsideBand(tick, navTick);
        // Zero unless beforeSwap charged MIN_FEE toward the NAV while the market was closed.
        uint160 towardSqrt;
        assembly ("memory-safe") {
            towardSqrt := tload(TOWARD_NAV_SLOT)
            tstore(TOWARD_NAV_SLOT, 0)
        }
        if (towardSqrt != 0 && (params.zeroForOne ? sqrtPriceX96 < towardSqrt : sqrtPriceX96 > towardSqrt)) revert CrossedNav();
        return (IHooks.afterSwap.selector, 0);
    }

    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta, bytes calldata)
        external
        pure
        returns (bytes4, BalanceDelta)
    {
        revert HookNotImplemented();
    }

    function beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta, bytes calldata)
        external
        pure
        returns (bytes4, BalanceDelta)
    {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    // ---- Views ----

    function poolKey() public view returns (PoolKey memory) {
        return PoolKey({
            currency0: currency0,
            currency1: currency1,
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(address(this))
        });
    }

    /// @notice The NAV swaps use now and the pool price it maps to. Reverts when the NAV is missing
    ///         or older than MAX_NAV_AGE.
    function nav() external view returns (uint256 answer, uint256 updatedAt, uint160 sqrtPriceX96) {
        (sqrtPriceX96, updatedAt, answer) = _nav();
    }

    /// @notice The fee a swap pays now, in hundredths of a basis point: for the NAV's age while the
    ///         market is open; while it is closed, the closed-market fee of a swap away from the NAV
    ///         (`swapFee` gives each direction's). Reverts like `nav()`.
    function currentFee() external view returns (uint24) {
        uint256 maxAge = _maxNavAge();
        (, uint256 updatedAt, ) = _navWithin(maxAge);
        return maxAge == MAX_NAV_AGE ? _fee(updatedAt) : _closedFee(updatedAt);
    }

    /// @notice The fee a swap in this direction (zeroForOne sells currency0) pays now, as beforeSwap
    ///         sets it. A closed-market swap at MIN_FEE toward the NAV also reverts CrossedNav if it
    ///         would end past it. Reverts like `nav()`.
    function swapFee(bool zeroForOne) external view returns (uint24 fee) {
        (fee, ) = _swapFee(zeroForOne);
    }

    /// @notice Every position `account` has opened, open or closed, oldest first.
    function positionsOf(address account) external view returns (uint256[] memory) {
        return _positionsOf[account];
    }

    /// @notice A position's bins, lowest first: each one's lower and upper tick and liquidity.
    function binsOf(uint256 id) external view returns (int24[] memory lowers, int24[] memory uppers, uint128[] memory liquidity) {
        Position memory position = positions[id];
        uint256 count = uint256(position.binsBelow) + position.binsAbove;
        lowers = new int24[](count);
        uppers = new int24[](count);
        liquidity = _liquidity[id];
        for (uint256 index = 0; index < count; index++) (lowers[index], uppers[index]) = _bin(position, index);
    }

    /// @notice What closing `id` would pay now: its tokens at the pool's price and their uncollected
    ///         fees, rounded down. Zero once closed.
    function positionAmounts(uint256 id) external view returns (uint256 amount0, uint256 amount1, uint256 fees0, uint256 fees1) {
        Position memory position = positions[id];
        if (!position.open) return (0, 0, 0, 0);
        uint128[] memory liquidity = _liquidity[id];
        for (uint256 index = 0; index < liquidity.length; index++) {
            (uint256 a0, uint256 a1, uint256 f0, uint256 f1) = _binAmounts(position, index, liquidity[index], bytes32(id));
            amount0 += a0 + f0;
            amount1 += a1 + f1;
            fees0 += f0;
            fees1 += f1;
        }
    }

    /// @dev One bin's tokens at the pool's price and its uncollected fees.
    function _binAmounts(Position memory position, uint256 index, uint128 liquidity, bytes32 salt)
        private
        view
        returns (uint256 amount0, uint256 amount1, uint256 fees0, uint256 fees1)
    {
        (uint160 sqrtPriceX96, int24 tick, , ) = poolManager.getSlot0(poolId);
        (int24 lower, int24 upper) = _bin(position, index);
        (amount0, amount1) = _amountsFor(lower, upper, liquidity, sqrtPriceX96, tick);
        (fees0, fees1) = _pendingFees(lower, upper, liquidity, salt);
    }

    // ---- Inside the pool manager's unlock ----

    function _open(bytes memory body) private returns (bytes memory) {
        (Position memory position, uint256 amount0, uint256 amount1, uint16[] memory weights) = abi.decode(body, (Position, uint256, uint256, uint16[]));
        position.center = _openingCenter(position);
        uint256 id = nextPositionId++;
        positions[id] = position;
        _positionsOf[position.owner].push(id);
        (uint256 owed0, uint256 owed1) = _addBins(id, position, amount0, amount1, weights);
        if (owed0 == 0 && owed1 == 0) revert InvalidAmount();
        _receive(currency0, position.owner, owed0);
        _receive(currency1, position.owner, owed1);
        emit PositionOpened(id, position.owner, position.shape, position.center, position.binTicks, position.binsBelow, position.binsAbove, owed0, owed1);
        return abi.encode(id);
    }

    /// @dev The interval the price is in, which must be within OPEN_TICKS of a fresh NAV, with room
    ///      for the bins on both sides.
    function _openingCenter(Position memory position) private view returns (int24 center) {
        (uint160 navSqrt, , ) = _nav();
        (, int24 tick, , ) = poolManager.getSlot0(poolId);
        int24 navTick = TickMath.getTickAtSqrtPrice(navSqrt);
        if (tick > navTick + OPEN_TICKS || tick < navTick - OPEN_TICKS) revert PriceAwayFromNav(tick, navTick);
        center = _floor(tick);
        if (
            center - int24(uint24(position.binsBelow)) * position.binTicks < TickMath.MIN_TICK
                || center + TICK_SPACING + int24(uint24(position.binsAbove)) * position.binTicks > TickMath.MAX_TICK
        ) revert InvalidShape();
    }

    /// @dev Adds every bin of a new position, each side's amount shared by the bins' weights, and
    ///      returns what it owes.
    function _addBins(uint256 id, Position memory position, uint256 amount0, uint256 amount1, uint16[] memory weights)
        private
        returns (uint256 owed0, uint256 owed1)
    {
        (uint256 below, uint256 above) = _sides(weights, position.binsBelow);
        for (uint256 index = 0; index < weights.length; index++) {
            bool isBelow = index < position.binsBelow;
            uint256 part = FullMath.mulDiv(isBelow ? amount1 : amount0, weights[index], isBelow ? below : above);
            (uint256 bin0, uint256 bin1) = _addBin(id, position, index, part);
            owed0 += bin0;
            owed1 += bin1;
        }
    }

    function _addBin(uint256 id, Position memory position, uint256 index, uint256 part) private returns (uint256 owed0, uint256 owed1) {
        (int24 lower, int24 upper) = _bin(position, index);
        uint128 amount = _binLiquidity(index < position.binsBelow, lower, upper, part);
        _liquidity[id].push(amount);
        if (amount == 0) return (0, 0);
        (BalanceDelta delta, ) = poolManager.modifyLiquidity(poolKey(), ModifyLiquidityParams(lower, upper, int256(uint256(amount)), bytes32(id)), "");
        return (uint256(uint128(-delta.amount0())), uint256(uint128(-delta.amount1())));
    }

    /// @dev A bin's liquidity for its `part` of its side's amount: currency1 below the price and
    ///      currency0 above it.
    function _binLiquidity(bool below, int24 lower, int24 upper, uint256 part) private pure returns (uint128) {
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(lower);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(upper);
        return below ? _liquidityForAmount1(sqrtLower, sqrtUpper, part) : _liquidityForAmount0(sqrtLower, sqrtUpper, part);
    }

    function _close(uint256 id) private returns (uint256 amount0, uint256 amount1) {
        Position memory position = positions[id];
        positions[id].open = false;
        uint128[] memory liquidity = _liquidity[id];
        PoolKey memory key = poolKey();
        for (uint256 index = 0; index < liquidity.length; index++) {
            if (liquidity[index] == 0) continue;
            (int24 lower, int24 upper) = _bin(position, index);
            (BalanceDelta delta, ) =
                poolManager.modifyLiquidity(key, ModifyLiquidityParams(lower, upper, -int256(uint256(liquidity[index])), bytes32(id)), "");
            amount0 += uint256(uint128(delta.amount0()));
            amount1 += uint256(uint128(delta.amount1()));
        }
        if (amount0 > 0) poolManager.take(currency0, position.owner, amount0);
        if (amount1 > 0) poolManager.take(currency1, position.owner, amount1);
        emit PositionClosed(id, position.owner, amount0, amount1);
    }

    /// @dev Bin `index` of a position, lowest first: the bins below end at `center`; the bins above
    ///      start one tick spacing over it, past the interval the price was in.
    function _bin(Position memory position, uint256 index) private pure returns (int24 lower, int24 upper) {
        if (index < position.binsBelow) {
            int24 steps = int24(uint24(position.binsBelow - index));
            lower = position.center - steps * position.binTicks;
            upper = lower + position.binTicks;
        } else {
            int24 steps = int24(uint24(index - position.binsBelow));
            lower = position.center + TICK_SPACING + steps * position.binTicks;
            upper = lower + position.binTicks;
        }
    }

    function _floor(int24 tick) private pure returns (int24) {
        int24 floored = (tick / TICK_SPACING) * TICK_SPACING;
        return tick < 0 && tick % TICK_SPACING != 0 ? floored - TICK_SPACING : floored;
    }

    /// @dev Pays the pool manager `amount` of `currency` from `payer`, which approved this contract.
    function _receive(Currency currency, address payer, uint256 amount) private {
        if (amount == 0) return;
        poolManager.sync(currency);
        (bool ok, bytes memory result) =
            Currency.unwrap(currency).call(abi.encodeWithSelector(0x23b872dd, payer, address(poolManager), amount)); // transferFrom
        if (!ok || (result.length != 0 && !abi.decode(result, (bool)))) revert TransferFailed();
        poolManager.settle();
    }

    // ---- Pricing ----

    /// @dev The NAV at most MAX_NAV_AGE old, or MAX_CLOSED_NAV_AGE while the market is closed.
    function _nav() private view returns (uint160 sqrtPriceX96, uint256 updatedAt, uint256 answer) {
        return _navWithin(_maxNavAge());
    }

    /// @dev MAX_NAV_AGE while the market is open by the session guard (always, without one), else
    ///      MAX_CLOSED_NAV_AGE: which of the two it returns says whether the market is open.
    function _maxNavAge() private view returns (uint256) {
        return address(sessionGuard) == address(0) || sessionGuard.isSessionOpen() ? MAX_NAV_AGE : MAX_CLOSED_NAV_AGE;
    }

    /// @dev The fee of a swap in this direction now. While the market is closed, a swap that moves
    ///      the price toward the NAV (down from above it, or up from below it) pays MIN_FEE and
    ///      returns the NAV's price as `towardSqrt`, which it may not pass; any other pays the
    ///      closed-market fee.
    function _swapFee(bool zeroForOne) private view returns (uint24 fee, uint160 towardSqrt) {
        uint256 maxAge = _maxNavAge();
        (uint160 navSqrt, uint256 updatedAt, ) = _navWithin(maxAge);
        if (maxAge == MAX_NAV_AGE) return (_fee(updatedAt), 0);
        (uint160 sqrtPriceX96, , , ) = poolManager.getSlot0(poolId);
        if (zeroForOne ? sqrtPriceX96 > navSqrt : sqrtPriceX96 < navSqrt) return (MIN_FEE, navSqrt);
        return (_closedFee(updatedAt), 0);
    }

    /// @dev The closed-market fee of a swap away from the NAV, for the record's age.
    function _closedFee(uint256 updatedAt) private view returns (uint24) {
        return _ramp(updatedAt, CLOSED_MIN_FEE, CLOSED_MAX_FEE, CLOSED_FEE_RAMP);
    }

    /// @dev A fee rising linearly from `low` at the record to `high` at `period` after it, then flat.
    function _ramp(uint256 updatedAt, uint24 low, uint24 high, uint256 period) private view returns (uint24) {
        uint256 age = block.timestamp > updatedAt ? block.timestamp - updatedAt : 0;
        if (age >= period) return high;
        return uint24(low + (uint256(high - low) * age) / period);
    }

    /// @dev The NAV at most `maxAge` old and the pool price it maps to; type(uint256).max skips the age.
    function _navWithin(uint256 maxAge) private view returns (uint160 sqrtPriceX96, uint256 updatedAt, uint256 answer) {
        (, int256 reported, , uint256 updated, ) = navFeed.latestRoundData();
        if (reported <= 0 || updated == 0) revert NavUnavailable();
        if (updated > block.timestamp + CLOCK_TOLERANCE) revert NavInFuture(updated);
        if (maxAge != type(uint256).max && block.timestamp > updated + maxAge) revert NavTooOld(updated);
        if (uint256(reported) > type(uint128).max) revert NavOutOfRange();
        answer = uint256(reported);
        updatedAt = updated;
        uint256 dollarsPerAsset = answer * dollarUnit;
        (uint256 numerator, uint256 denominator) = assetIsCurrency0 ? (dollarsPerAsset, navUnit) : (navUnit, dollarsPerAsset);
        if (numerator / denominator >= 1 << 64) revert NavOutOfRange();
        uint256 root = _sqrt(FullMath.mulDiv(numerator, 1 << 192, denominator));
        if (root <= TickMath.MIN_SQRT_PRICE) revert NavOutOfRange();
        sqrtPriceX96 = uint160(root);
    }

    /// @dev The fee while the market is open, for the record's age (at most MAX_NAV_AGE then).
    function _fee(uint256 updatedAt) private view returns (uint24) {
        return _ramp(updatedAt, MIN_FEE, MAX_FEE, MAX_NAV_AGE);
    }

    function _amountsFor(int24 lower, int24 upper, uint128 liquidity, uint160 sqrtPriceX96, int24 tick)
        private
        pure
        returns (uint256 amount0, uint256 amount1)
    {
        if (liquidity == 0) return (0, 0);
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(lower);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(upper);
        if (tick < lower) {
            amount0 = SqrtPriceMath.getAmount0Delta(sqrtLower, sqrtUpper, liquidity, false);
        } else if (tick < upper) {
            amount0 = SqrtPriceMath.getAmount0Delta(sqrtPriceX96, sqrtUpper, liquidity, false);
            amount1 = SqrtPriceMath.getAmount1Delta(sqrtLower, sqrtPriceX96, liquidity, false);
        } else {
            amount1 = SqrtPriceMath.getAmount1Delta(sqrtLower, sqrtUpper, liquidity, false);
        }
    }

    function _pendingFees(int24 lower, int24 upper, uint128 liquidity, bytes32 salt) private view returns (uint256 fees0, uint256 fees1) {
        if (liquidity == 0) return (0, 0);
        (uint256 inside0, uint256 inside1) = poolManager.getFeeGrowthInside(poolId, lower, upper);
        bytes32 positionKey = keccak256(abi.encodePacked(address(this), lower, upper, salt));
        (, uint256 last0, uint256 last1) = poolManager.getPositionInfo(poolId, positionKey);
        unchecked {
            fees0 = FullMath.mulDiv(inside0 - last0, liquidity, FixedPoint128.Q128);
            fees1 = FullMath.mulDiv(inside1 - last1, liquidity, FixedPoint128.Q128);
        }
    }

    // Uniswap's LiquidityAmounts for one token, rounded down: adding the result never needs more
    // than the amount given.
    function _liquidityForAmount0(uint160 sqrtLower, uint160 sqrtUpper, uint256 amount0) private pure returns (uint128) {
        uint256 intermediate = FullMath.mulDiv(sqrtLower, sqrtUpper, FixedPoint96.Q96);
        return _toUint128(FullMath.mulDiv(amount0, intermediate, sqrtUpper - sqrtLower));
    }

    function _liquidityForAmount1(uint160 sqrtLower, uint160 sqrtUpper, uint256 amount1) private pure returns (uint128) {
        return _toUint128(FullMath.mulDiv(amount1, FixedPoint96.Q96, sqrtUpper - sqrtLower));
    }

    function _toUint128(uint256 value) private pure returns (uint128) {
        if (value > type(uint128).max) revert InvalidAmount();
        return uint128(value);
    }

    /// @dev Floor of the square root, as OpenZeppelin's Math.sqrt.
    function _sqrt(uint256 x) private pure returns (uint256) {
        if (x == 0) return 0;
        uint256 xx = x;
        uint256 r = 1;
        if (xx >= 0x100000000000000000000000000000000) {
            xx >>= 128;
            r <<= 64;
        }
        if (xx >= 0x10000000000000000) {
            xx >>= 64;
            r <<= 32;
        }
        if (xx >= 0x100000000) {
            xx >>= 32;
            r <<= 16;
        }
        if (xx >= 0x10000) {
            xx >>= 16;
            r <<= 8;
        }
        if (xx >= 0x100) {
            xx >>= 8;
            r <<= 4;
        }
        if (xx >= 0x10) {
            xx >>= 4;
            r <<= 2;
        }
        if (xx >= 0x8) r <<= 1;
        for (uint256 i = 0; i < 7; i++) r = (r + x / r) >> 1;
        uint256 r1 = x / r;
        return r < r1 ? r : r1;
    }
}

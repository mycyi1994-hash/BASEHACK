// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {GrabitBlackScholes} from "./GrabitBlackScholes.sol";

interface IPutDeskFund {
    function dollar() external view returns (address);
    function registry() external view returns (address);
    function productId() external view returns (bytes32);
    function currentNav() external view returns (uint256 navPerShareMicros, uint64 effectiveAt);
}

interface IPutDeskDollar {
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
}

interface IPutDeskRegistry {
    function publishedPayload(bytes32 payloadHash) external view returns (bool);
    function previousEffectiveAt(bytes32 payloadHash) external view returns (uint64);
    function latestNav(bytes32 productId)
        external
        view
        returns (uint256 navPerShareMicros, uint256 sharesOutstandingMicros, bytes32 holdingsHash, uint64 effectiveAt, uint64 publishedAt);
}

/// @title GrabitPutDesk
/// @notice A cash-secured put desk on MAG7 (demo dollars, Base Sepolia), the other half of the options
///         desk next to GrabitCallDesk. Writers deposit demo dollars (dUSD) as collateral for the
///         next weekly epoch. When the epoch starts, the desk writes one-week European puts on MAG7,
///         struck `strikeBps` below the NAV recorded at the start, on as many shares as the
///         collateral covers at the strike, and sells them to anyone for dUSD at the Black–Scholes
///         price of the moment: the latest NAV (at most an hour old), the time left, and a volatility
///         and rate fixed at deployment. At expiry the puts are cash-settled in dUSD against the first
///         MAG7 NAV record at or after expiry: buyers receive size × max(K − NAV, 0), and writers get
///         their collateral back less those payouts, plus every premium, pro rata.
/// @dev No owner, no administrator, no pause, nothing to configure after deployment. Every step is
///      open to anyone: depositing, starting an epoch, buying puts, submitting the settlement
///      record, settling, voiding and claiming. The desk never holds MAG7.
///
///      Cash-secured. An epoch sells puts on at most collateral / strike shares (rounded down), so
///      what the puts can pay, sold × K, never exceeds the collateral, even if MAG7 went to nothing.
///
///      Settlement record. As in GrabitCallDesk: the registry remembers the hash of every record it
///      accepted (`publishedPayload`) and the effective time of the record before each
///      (`previousEffectiveAt`); after expiry anyone submits a record with effective time at or after
///      expiry whose predecessor is from before expiry, which makes it the first record at or after
///      expiry, and no other record can be submitted. CHALLENGE_WINDOW then passes before the epoch
///      settles. Records are taken only during the US equity session, so an expiry on a weekend, a holiday or
///      overnight settles on the first record of the next session. With no record within
///      VOID_AFTER of expiry, anyone can void the epoch: buyers get their premiums back and writers
///      all of their collateral.
///
///      Rounding never pays out more than the desk holds: a buyer's payout is rounded down, the
///      buyers' reserve is the payout on the total sold rounded down (at least the sum of theirs,
///      and capped by the collateral), and each writer's part of what is left and of the premiums is
///      rounded down. Dust stays in the desk. Amounts are micros (6 decimals, like MAG7 and dUSD).
contract GrabitPutDesk {
    enum EpochStatus {
        Pending,
        Live,
        Settled,
        Voided
    }

    struct Epoch {
        EpochStatus status;
        uint64 startedAt;
        uint64 expiry;
        /// The effective time and NAV of the record the strike was set from.
        uint64 startNavEffectiveAt;
        uint256 startNavMicros;
        uint256 strikeMicros;
        /// The Black–Scholes premium per share when the epoch started (later sales price the time left).
        uint256 startPremiumMicros;
        /// dUSD deposited as collateral for the epoch.
        uint256 collateralMicros;
        /// The MAG7 shares the collateral secures at the strike, puts sold on them, and the dUSD those puts paid.
        uint256 capacityShares;
        uint256 soldShares;
        uint256 premiumsMicros;
        /// The settlement record: the candidate while Live, the final one once Settled.
        uint256 settlementNavMicros;
        uint64 settlementEffectiveAt;
        uint64 settlementSubmittedAt;
        /// dUSD reserved for the buyers at settlement.
        uint256 payoutMicros;
    }

    uint256 private constant ONE_SHARE = 1e6;
    uint256 private constant BPS = 10_000;

    /// @notice Each epoch's puts expire this long after it starts.
    uint256 public constant EPOCH_DURATION = 7 days;
    /// @notice Sales stop this long before expiry.
    uint256 public constant SALES_CLOSE = 1 days;
    /// @notice The settlement record is on chain this long before settle() makes it final.
    uint256 public constant CHALLENGE_WINDOW = 2 hours;
    /// @notice With no settlement record this long after expiry, anyone can void the epoch.
    uint256 public constant VOID_AFTER = 14 days;

    IPutDeskFund public immutable fund;
    IPutDeskDollar public immutable dollar;
    IPutDeskRegistry public immutable registry;
    bytes32 public immutable productId;
    /// @notice The strike below the starting NAV, in basis points.
    uint256 public immutable strikeBps;
    /// @notice The implied volatility and the rate in the premium, a year, scaled by 1e18.
    uint256 public immutable volatilityWad;
    uint256 public immutable rateWad;

    /// @notice The epoch taking deposits now; it starts once the one before it is settled or voided.
    uint256 public pendingEpoch = 1;
    /// @notice The latest epoch that started (0 before the first).
    uint256 public lastStartedEpoch;

    mapping(uint256 => Epoch) private _epochs;
    mapping(uint256 => mapping(address => uint256)) public depositOf;
    mapping(uint256 => mapping(address => uint256)) public putsOf;
    mapping(uint256 => mapping(address => uint256)) public premiumPaidOf;
    mapping(uint256 => mapping(address => bool)) public claimed;

    uint256 private _lock = 1;

    event Deposited(uint256 indexed epoch, address indexed account, uint256 dollars);
    event DepositWithdrawn(uint256 indexed epoch, address indexed account, uint256 dollars);
    event EpochStarted(
        uint256 indexed epoch,
        uint256 startNavMicros,
        uint64 startNavEffectiveAt,
        uint256 strikeMicros,
        uint64 expiry,
        uint256 premiumPerShareMicros,
        uint256 collateralMicros,
        uint256 capacityShares
    );
    event PutsBought(uint256 indexed epoch, address indexed buyer, uint256 shares, uint256 premiumMicros, uint256 navMicros, uint64 navEffectiveAt);
    event SettlementSubmitted(uint256 indexed epoch, address indexed submitter, uint256 navMicros, uint64 effectiveAt);
    event EpochSettled(uint256 indexed epoch, uint256 navMicros, uint64 effectiveAt, uint256 payoutMicros, uint256 premiumsMicros);
    event EpochVoided(uint256 indexed epoch);
    /// `collateral` is the writer's collateral back (deposited again when `rolled`); `dollars` the
    /// premiums, the buyer's payout, or the premium refunded by a void.
    event Claimed(uint256 indexed epoch, address indexed account, uint256 collateral, uint256 dollars, bool rolled);

    error InvalidAddress();
    error InvalidTerms();
    error InvalidAmount();
    error InsufficientDeposit();
    error EpochNotLive();
    error EpochNotFinal();
    error PreviousEpochOpen();
    error NothingDeposited();
    error CollateralTooSmall();
    error SalesClosed();
    error CapacityExceeded(uint256 available);
    error PremiumTooSmall();
    error SlippageExceeded(uint256 premiumMicros);
    error NotExpired(uint64 expiry);
    error RecordBeforeExpiry();
    error RecordNotPublished();
    error RecordNotFirst();
    error RecordNotEarlier();
    error ChallengeWindowOpen(uint64 endsAt);
    error ChallengeWindowClosed();
    error NoSettlementRecord();
    error SettlementRecorded();
    error TooEarlyToVoid(uint64 voidableAt);
    error AlreadyClaimed();
    error NothingToClaim();
    error TransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address basketFund, uint256 strikeBps_, uint256 volatilityWad_, uint256 rateWad_) {
        if (basketFund.code.length == 0) revert InvalidAddress();
        // A strike 0% to 50% below the NAV, a volatility of 1% to 200% and a rate of 0% to 20% a year.
        if (strikeBps_ > 5_000 || volatilityWad_ < 0.01e18 || volatilityWad_ > 2e18 || rateWad_ > 0.2e18) revert InvalidTerms();
        address dollar_ = IPutDeskFund(basketFund).dollar();
        address registry_ = IPutDeskFund(basketFund).registry();
        if (dollar_ == address(0) || registry_ == address(0)) revert InvalidAddress();
        // Settlement needs the registry's link from each record to the one before it. A registry
        // without it could never settle an epoch, so it is refused here (the call reverts).
        if (IPutDeskRegistry(registry_).previousEffectiveAt(bytes32(0)) != 0) revert InvalidAddress();
        fund = IPutDeskFund(basketFund);
        dollar = IPutDeskDollar(dollar_);
        registry = IPutDeskRegistry(registry_);
        productId = IPutDeskFund(basketFund).productId();
        strikeBps = strikeBps_;
        volatilityWad = volatilityWad_;
        rateWad = rateWad_;
    }

    // ---- Views ----

    /// @notice Everything recorded about an epoch.
    function epoch(uint256 id) external view returns (Epoch memory) {
        return _epochs[id];
    }

    /// @notice The strike for a starting NAV: NAV × (1 − strikeBps), rounded down to the micro.
    function strikeFor(uint256 navMicros) public view returns (uint256) {
        return navMicros * (BPS - strikeBps) / BPS;
    }

    /// @notice The MAG7 shares `collateralMicros` secures at `strikeMicros`: collateral / K, rounded down.
    function capacityFor(uint256 collateralMicros, uint256 strikeMicros) public pure returns (uint256) {
        return collateralMicros * ONE_SHARE / strikeMicros;
    }

    /// @notice The Black–Scholes price of one put (on one MAG7 share), in micros, at this desk's
    ///         volatility and rate.
    function premiumPerShare(uint256 spotMicros, uint256 strikeMicros, uint256 secondsToExpiry) public view returns (uint256) {
        return GrabitBlackScholes.putPrice(spotMicros, strikeMicros, secondsToExpiry, volatilityWad, rateWad);
    }

    /// @notice What puts on `shares` of the live epoch cost now: the price per share and the total,
    ///         rounded up, at the NAV it is priced from. Reverts as buyPuts would before payment.
    function quote(uint256 shares) public view returns (uint256 perShareMicros, uint256 premiumMicros, uint256 navMicros, uint64 navEffectiveAt) {
        uint256 id = lastStartedEpoch;
        Epoch storage e = _epochs[id];
        if (id == 0 || e.status != EpochStatus.Live) revert EpochNotLive();
        if (block.timestamp + SALES_CLOSE > e.expiry) revert SalesClosed();
        if (shares == 0) revert InvalidAmount();
        uint256 available = e.capacityShares - e.soldShares;
        if (shares > available) revert CapacityExceeded(available);
        (navMicros, navEffectiveAt) = fund.currentNav();
        perShareMicros = premiumPerShare(navMicros, e.strikeMicros, e.expiry - block.timestamp);
        premiumMicros = _ceilDiv(shares * perShareMicros, ONE_SHARE);
        if (premiumMicros == 0) revert PremiumTooSmall();
    }

    /// @notice What puts on `shares` pay at a settlement NAV, in dUSD: shares × (K − NAV) / 1e6, rounded down.
    function payoutFor(uint256 shares, uint256 strikeMicros, uint256 settlementNavMicros) public pure returns (uint256) {
        if (settlementNavMicros >= strikeMicros) return 0;
        return shares * (strikeMicros - settlementNavMicros) / ONE_SHARE;
    }

    /// @notice What `account` can claim from a settled or voided epoch, all in dUSD: the writer's
    ///         collateral back, and the premiums, the buyer's payout or a refunded premium.
    function claimable(uint256 id, address account) public view returns (uint256 collateral, uint256 dollars) {
        Epoch storage e = _epochs[id];
        if (claimed[id][account]) return (0, 0);
        uint256 deposited = depositOf[id][account];
        if (e.status == EpochStatus.Settled) {
            if (deposited != 0) {
                collateral = (e.collateralMicros - e.payoutMicros) * deposited / e.collateralMicros;
                dollars = e.premiumsMicros * deposited / e.collateralMicros;
            }
            dollars += payoutFor(putsOf[id][account], e.strikeMicros, e.settlementNavMicros);
        } else if (e.status == EpochStatus.Voided) {
            collateral = deposited;
            dollars = premiumPaidOf[id][account];
        }
    }

    // ---- Writers ----

    /// @notice Deposits `dollars` dUSD (approved to this desk) as collateral for the pending epoch.
    function deposit(uint256 dollars) external nonReentrant {
        if (dollars == 0) revert InvalidAmount();
        uint256 id = pendingEpoch;
        depositOf[id][msg.sender] += dollars;
        _epochs[id].collateralMicros += dollars;
        emit Deposited(id, msg.sender, dollars);
        if (!dollar.transferFrom(msg.sender, address(this), dollars)) revert TransferFailed();
    }

    /// @notice Takes back `dollars` of a deposit before its epoch starts.
    function withdrawDeposit(uint256 dollars) external nonReentrant {
        uint256 id = pendingEpoch;
        uint256 deposited = depositOf[id][msg.sender];
        if (dollars == 0) revert InvalidAmount();
        if (dollars > deposited) revert InsufficientDeposit();
        depositOf[id][msg.sender] = deposited - dollars;
        _epochs[id].collateralMicros -= dollars;
        emit DepositWithdrawn(id, msg.sender, dollars);
        if (!dollar.transfer(msg.sender, dollars)) revert TransferFailed();
    }

    // ---- The epoch ----

    /// @notice Starts the pending epoch once the one before it is final: the strike is set from the
    ///         latest NAV record (at most an hour old), the capacity from the collateral at that
    ///         strike, and expiry is EPOCH_DURATION from now.
    function startEpoch() external nonReentrant returns (uint256 id) {
        uint256 previous = lastStartedEpoch;
        if (previous != 0) {
            EpochStatus status = _epochs[previous].status;
            if (status != EpochStatus.Settled && status != EpochStatus.Voided) revert PreviousEpochOpen();
        }
        id = pendingEpoch;
        Epoch storage e = _epochs[id];
        if (e.collateralMicros == 0) revert NothingDeposited();
        (uint256 nav, uint64 effectiveAt) = fund.currentNav();
        uint256 strike = strikeFor(nav);
        if (strike == 0) revert InvalidTerms();
        uint256 capacity = capacityFor(e.collateralMicros, strike);
        if (capacity == 0) revert CollateralTooSmall();
        uint64 expiry = uint64(block.timestamp + EPOCH_DURATION);
        uint256 premium = premiumPerShare(nav, strike, EPOCH_DURATION);
        e.status = EpochStatus.Live;
        e.startedAt = uint64(block.timestamp);
        e.expiry = expiry;
        e.startNavEffectiveAt = effectiveAt;
        e.startNavMicros = nav;
        e.strikeMicros = strike;
        e.startPremiumMicros = premium;
        e.capacityShares = capacity;
        lastStartedEpoch = id;
        pendingEpoch = id + 1;
        emit EpochStarted(id, nav, effectiveAt, strike, expiry, premium, e.collateralMicros, capacity);
    }

    // ---- Buyers ----

    /// @notice Buys puts on `shares` MAG7 of the live epoch for dUSD (approved to this desk), at the
    ///         Black–Scholes price now. Reverts if that costs more than `maxPremiumMicros`.
    function buyPuts(uint256 shares, uint256 maxPremiumMicros) external nonReentrant returns (uint256 premiumMicros) {
        uint256 navMicros;
        uint64 navEffectiveAt;
        (, premiumMicros, navMicros, navEffectiveAt) = quote(shares);
        if (premiumMicros > maxPremiumMicros) revert SlippageExceeded(premiumMicros);
        uint256 id = lastStartedEpoch;
        Epoch storage e = _epochs[id];
        e.soldShares += shares;
        e.premiumsMicros += premiumMicros;
        putsOf[id][msg.sender] += shares;
        premiumPaidOf[id][msg.sender] += premiumMicros;
        emit PutsBought(id, msg.sender, shares, premiumMicros, navMicros, navEffectiveAt);
        if (!dollar.transferFrom(msg.sender, address(this), premiumMicros)) revert TransferFailed();
    }

    // ---- Settlement ----

    /// @notice Submits the first published NAV record at or after the epoch's expiry as its
    ///         settlement record; any other record reverts. The submission opens CHALLENGE_WINDOW,
    ///         after which settle() makes it final.
    function submitSettlement(uint256 id, uint256 navMicros, uint256 sharesOutstandingMicros, bytes32 holdingsHash, uint64 effectiveAt) public {
        Epoch storage e = _epochs[id];
        if (e.status != EpochStatus.Live) revert EpochNotLive();
        if (block.timestamp < e.expiry) revert NotExpired(e.expiry);
        if (effectiveAt < e.expiry || effectiveAt > block.timestamp) revert RecordBeforeExpiry();
        bytes32 payloadHash = keccak256(abi.encode(productId, navMicros, sharesOutstandingMicros, holdingsHash, effectiveAt));
        if (navMicros == 0 || !registry.publishedPayload(payloadHash)) revert RecordNotPublished();
        // The registry links every record to the one before it: with that one before expiry, this is
        // the first record at or after expiry, and no later record can be put in its place.
        if (registry.previousEffectiveAt(payloadHash) >= e.expiry) revert RecordNotFirst();
        if (e.settlementSubmittedAt == 0) {
            e.settlementSubmittedAt = uint64(block.timestamp);
        } else {
            if (block.timestamp >= uint256(e.settlementSubmittedAt) + CHALLENGE_WINDOW) revert ChallengeWindowClosed();
            if (effectiveAt >= e.settlementEffectiveAt) revert RecordNotEarlier();
        }
        e.settlementNavMicros = navMicros;
        e.settlementEffectiveAt = effectiveAt;
        emit SettlementSubmitted(id, msg.sender, navMicros, effectiveAt);
    }

    /// @notice Submits the registry's latest record, as submitSettlement does.
    function submitLatestSettlement(uint256 id) external {
        (uint256 nav, uint256 sharesOutstanding, bytes32 holdingsHash, uint64 effectiveAt,) = registry.latestNav(productId);
        submitSettlement(id, nav, sharesOutstanding, holdingsHash, effectiveAt);
    }

    /// @notice Settles the epoch on its settlement record once CHALLENGE_WINDOW has passed.
    function settle(uint256 id) external {
        Epoch storage e = _epochs[id];
        if (e.status != EpochStatus.Live) revert EpochNotLive();
        if (e.settlementSubmittedAt == 0) revert NoSettlementRecord();
        uint64 endsAt = uint64(uint256(e.settlementSubmittedAt) + CHALLENGE_WINDOW);
        if (block.timestamp < endsAt) revert ChallengeWindowOpen(endsAt);
        uint256 payout = payoutFor(e.soldShares, e.strikeMicros, e.settlementNavMicros);
        // Never above the collateral: sold ≤ collateral / K already ensures it; this keeps it so.
        e.payoutMicros = payout < e.collateralMicros ? payout : e.collateralMicros;
        e.status = EpochStatus.Settled;
        emit EpochSettled(id, e.settlementNavMicros, e.settlementEffectiveAt, e.payoutMicros, e.premiumsMicros);
    }

    /// @notice Voids an epoch that no settlement record reached within VOID_AFTER of expiry:
    ///         buyers get their premiums back and writers all of their collateral.
    function voidEpoch(uint256 id) external {
        Epoch storage e = _epochs[id];
        if (e.status != EpochStatus.Live) revert EpochNotLive();
        if (e.settlementSubmittedAt != 0) revert SettlementRecorded();
        uint64 voidableAt = uint64(uint256(e.expiry) + VOID_AFTER);
        if (block.timestamp < voidableAt) revert TooEarlyToVoid(voidableAt);
        e.status = EpochStatus.Voided;
        emit EpochVoided(id);
    }

    // ---- Claims ----

    /// @notice Pays out what the caller has in a settled or voided epoch, as a writer and as a buyer.
    function claim(uint256 id) external nonReentrant returns (uint256 collateral, uint256 dollars) {
        (collateral, dollars) = _claim(id);
        emit Claimed(id, msg.sender, collateral, dollars, false);
        uint256 total = collateral + dollars;
        if (total != 0 && !dollar.transfer(msg.sender, total)) revert TransferFailed();
    }

    /// @notice Claims as claim() does, but deposits the collateral for the pending epoch instead of
    ///         sending it; the premiums and any payout are sent.
    function claimAndDeposit(uint256 id) external nonReentrant returns (uint256 collateral, uint256 dollars) {
        (collateral, dollars) = _claim(id);
        uint256 next = pendingEpoch;
        if (collateral != 0) {
            depositOf[next][msg.sender] += collateral;
            _epochs[next].collateralMicros += collateral;
            emit Deposited(next, msg.sender, collateral);
        }
        emit Claimed(id, msg.sender, collateral, dollars, true);
        if (dollars != 0 && !dollar.transfer(msg.sender, dollars)) revert TransferFailed();
    }

    function _claim(uint256 id) private returns (uint256 collateral, uint256 dollars) {
        EpochStatus status = _epochs[id].status;
        if (status != EpochStatus.Settled && status != EpochStatus.Voided) revert EpochNotFinal();
        if (claimed[id][msg.sender]) revert AlreadyClaimed();
        (collateral, dollars) = claimable(id, msg.sender);
        if (collateral == 0 && dollars == 0) revert NothingToClaim();
        claimed[id][msg.sender] = true;
    }

    function _ceilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        return (a + b - 1) / b;
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {GrabitBlackScholes} from "./GrabitBlackScholes.sol";

interface IDeskFund {
    function dollar() external view returns (address);
    function registry() external view returns (address);
    function productId() external view returns (bytes32);
    function currentNav() external view returns (uint256 navPerShareMicros, uint64 effectiveAt);
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
}

interface IDeskDollar {
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
}

interface IDeskRegistry {
    function publishedPayload(bytes32 payloadHash) external view returns (bool);
    function previousEffectiveAt(bytes32 payloadHash) external view returns (uint64);
    function latestNav(bytes32 productId)
        external
        view
        returns (uint256 navPerShareMicros, uint256 sharesOutstandingMicros, bytes32 holdingsHash, uint64 effectiveAt, uint64 publishedAt);
}

/// @title GrabitCallDesk
/// @notice A covered call desk on MAG7 (demo dollars, Base Sepolia). MAG7 holders deposit shares
///         for the next weekly epoch. When the epoch starts, the desk writes one-week European calls
///         on those shares, struck `strikeBps` above the NAV recorded at the start, and sells them
///         to anyone for demo dollars (dUSD) at the Black–Scholes price of the moment: the latest
///         NAV (at most an hour old), the time left, and a volatility and rate fixed at deployment.
///         At expiry the calls are cash-settled against the first MAG7 NAV record at or after
///         expiry: buyers receive MAG7 worth what their calls are in the money, and depositors get
///         their shares back less those payouts, plus every premium, pro rata.
/// @dev No owner, no administrator, no pause, nothing to configure after deployment. Every step
///      is open to anyone: depositing, starting an epoch, buying calls, submitting the settlement
///      record, settling, voiding and claiming.
///
///      Settlement record. The registry keeps only its latest record, but it remembers the hash of
///      every record it accepted (`publishedPayload`) and, for each, the effective time of the
///      record before it (`previousEffectiveAt`). After expiry anyone submits a record with
///      effective time at or after expiry; the registry proves that it was published and that the
///      record before it is from before expiry, so it is the first record at or after expiry and
///      no other can be submitted, whoever is watching. The app finds it from the registry's
///      NavPublished events and anyone can check the same way. CHALLENGE_WINDOW then passes before
///      the epoch settles; in it an earlier published record at or after expiry would still
///      replace a later one, a second check that the registry's link already makes moot.
///      Records are taken only during the US equity session, so an expiry on a weekend, a holiday
///      or overnight settles on the first record of the next session: the frozen feed never prices
///      a settlement. If no record at or after expiry is submitted within VOID_AFTER of expiry
///      (the NAV stopped), anyone can void the epoch: every buyer gets the premium back and every
///      depositor all of the shares.
///
///      Rounding never pays out more than the desk holds: a buyer's payout is rounded down, the
///      buyers' reserve is the payout on the total sold rounded down (at least the sum of theirs),
///      and each depositor's part of what is left and of the premiums is rounded down. Dust stays
///      in the desk. Amounts are micros (6 decimals, like MAG7 and dUSD).
///
///      MAG7 is transferable only while the fund is not paused, so a paused fund also holds up
///      deposits and claims here until it is unpaused; it cannot move anything out of the desk.
contract GrabitCallDesk {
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
        /// MAG7 deposited for the epoch, calls sold on it, and the demo dollars those calls paid.
        uint256 depositedShares;
        uint256 soldShares;
        uint256 premiumsMicros;
        /// The settlement record: the candidate while Live, the final one once Settled.
        uint256 settlementNavMicros;
        uint64 settlementEffectiveAt;
        uint64 settlementSubmittedAt;
        /// MAG7 reserved for the buyers at settlement.
        uint256 payoutShares;
    }

    uint256 private constant ONE_SHARE = 1e6;
    uint256 private constant BPS = 10_000;

    /// @notice Each epoch's calls expire this long after it starts.
    uint256 public constant EPOCH_DURATION = 7 days;
    /// @notice Sales stop this long before expiry.
    uint256 public constant SALES_CLOSE = 1 days;
    /// @notice The settlement record is on chain this long before settle() makes it final.
    uint256 public constant CHALLENGE_WINDOW = 2 hours;
    /// @notice With no settlement record this long after expiry, anyone can void the epoch.
    uint256 public constant VOID_AFTER = 14 days;

    IDeskFund public immutable fund;
    IDeskDollar public immutable dollar;
    IDeskRegistry public immutable registry;
    bytes32 public immutable productId;
    /// @notice The strike above the starting NAV, in basis points.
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
    mapping(uint256 => mapping(address => uint256)) public callsOf;
    mapping(uint256 => mapping(address => uint256)) public premiumPaidOf;
    mapping(uint256 => mapping(address => bool)) public claimed;

    uint256 private _lock = 1;

    event Deposited(uint256 indexed epoch, address indexed account, uint256 shares);
    event DepositWithdrawn(uint256 indexed epoch, address indexed account, uint256 shares);
    event EpochStarted(
        uint256 indexed epoch,
        uint256 startNavMicros,
        uint64 startNavEffectiveAt,
        uint256 strikeMicros,
        uint64 expiry,
        uint256 premiumPerShareMicros,
        uint256 depositedShares
    );
    event CallsBought(uint256 indexed epoch, address indexed buyer, uint256 shares, uint256 premiumMicros, uint256 navMicros, uint64 navEffectiveAt);
    event SettlementSubmitted(uint256 indexed epoch, address indexed submitter, uint256 navMicros, uint64 effectiveAt);
    event EpochSettled(uint256 indexed epoch, uint256 navMicros, uint64 effectiveAt, uint256 payoutShares, uint256 premiumsMicros);
    event EpochVoided(uint256 indexed epoch);
    event Claimed(uint256 indexed epoch, address indexed account, uint256 shares, uint256 dollars, bool rolled);

    error InvalidAddress();
    error InvalidTerms();
    error InvalidAmount();
    error InsufficientDeposit();
    error EpochNotLive();
    error EpochNotFinal();
    error PreviousEpochOpen();
    error NothingDeposited();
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
        // A strike 0% to 50% above the NAV, a volatility of 1% to 200% and a rate of 0% to 20% a year.
        if (strikeBps_ > 5_000 || volatilityWad_ < 0.01e18 || volatilityWad_ > 2e18 || rateWad_ > 0.2e18) revert InvalidTerms();
        address dollar_ = IDeskFund(basketFund).dollar();
        address registry_ = IDeskFund(basketFund).registry();
        if (dollar_ == address(0) || registry_ == address(0)) revert InvalidAddress();
        // Settlement needs the registry's link from each record to the one before it. A registry
        // without it could never settle an epoch, so it is refused here (the call reverts).
        if (IDeskRegistry(registry_).previousEffectiveAt(bytes32(0)) != 0) revert InvalidAddress();
        fund = IDeskFund(basketFund);
        dollar = IDeskDollar(dollar_);
        registry = IDeskRegistry(registry_);
        productId = IDeskFund(basketFund).productId();
        strikeBps = strikeBps_;
        volatilityWad = volatilityWad_;
        rateWad = rateWad_;
    }

    // ---- Views ----

    /// @notice Everything recorded about an epoch.
    function epoch(uint256 id) external view returns (Epoch memory) {
        return _epochs[id];
    }

    /// @notice The strike for a starting NAV: NAV × (1 + strikeBps), rounded up to the micro.
    function strikeFor(uint256 navMicros) public view returns (uint256) {
        return _ceilDiv(navMicros * (BPS + strikeBps), BPS);
    }

    /// @notice The Black–Scholes price of one call (one MAG7 share), in micros, at this desk's
    ///         volatility and rate.
    function premiumPerShare(uint256 spotMicros, uint256 strikeMicros, uint256 secondsToExpiry) public view returns (uint256) {
        return GrabitBlackScholes.callPrice(spotMicros, strikeMicros, secondsToExpiry, volatilityWad, rateWad);
    }

    /// @notice What `shares` calls of the live epoch cost now: the price per share and the total,
    ///         rounded up, at the NAV it is priced from. Reverts as buyCalls would before payment.
    function quote(uint256 shares) public view returns (uint256 perShareMicros, uint256 premiumMicros, uint256 navMicros, uint64 navEffectiveAt) {
        uint256 id = lastStartedEpoch;
        Epoch storage e = _epochs[id];
        if (id == 0 || e.status != EpochStatus.Live) revert EpochNotLive();
        if (block.timestamp + SALES_CLOSE > e.expiry) revert SalesClosed();
        if (shares == 0) revert InvalidAmount();
        uint256 available = e.depositedShares - e.soldShares;
        if (shares > available) revert CapacityExceeded(available);
        (navMicros, navEffectiveAt) = fund.currentNav();
        perShareMicros = premiumPerShare(navMicros, e.strikeMicros, e.expiry - block.timestamp);
        premiumMicros = _ceilDiv(shares * perShareMicros, ONE_SHARE);
        if (premiumMicros == 0) revert PremiumTooSmall();
    }

    /// @notice What a buyer's calls pay per settlement NAV, in MAG7: shares × (NAV − K) / NAV, rounded down.
    function payoutFor(uint256 shares, uint256 strikeMicros, uint256 settlementNavMicros) public pure returns (uint256) {
        if (settlementNavMicros <= strikeMicros) return 0;
        return shares * (settlementNavMicros - strikeMicros) / settlementNavMicros;
    }

    /// @notice What `account` can claim from a settled or voided epoch: MAG7 and demo dollars.
    function claimable(uint256 id, address account) public view returns (uint256 shares, uint256 dollars) {
        Epoch storage e = _epochs[id];
        if (claimed[id][account]) return (0, 0);
        uint256 deposited = depositOf[id][account];
        if (e.status == EpochStatus.Settled) {
            if (deposited != 0) {
                shares = (e.depositedShares - e.payoutShares) * deposited / e.depositedShares;
                dollars = e.premiumsMicros * deposited / e.depositedShares;
            }
            shares += payoutFor(callsOf[id][account], e.strikeMicros, e.settlementNavMicros);
        } else if (e.status == EpochStatus.Voided) {
            shares = deposited;
            dollars = premiumPaidOf[id][account];
        }
    }

    // ---- Depositors ----

    /// @notice Deposits `shares` MAG7 (approved to this desk) for the pending epoch.
    function deposit(uint256 shares) external nonReentrant {
        if (shares == 0) revert InvalidAmount();
        uint256 id = pendingEpoch;
        depositOf[id][msg.sender] += shares;
        _epochs[id].depositedShares += shares;
        emit Deposited(id, msg.sender, shares);
        if (!fund.transferFrom(msg.sender, address(this), shares)) revert TransferFailed();
    }

    /// @notice Takes back `shares` of a deposit before its epoch starts.
    function withdrawDeposit(uint256 shares) external nonReentrant {
        uint256 id = pendingEpoch;
        uint256 deposited = depositOf[id][msg.sender];
        if (shares == 0) revert InvalidAmount();
        if (shares > deposited) revert InsufficientDeposit();
        depositOf[id][msg.sender] = deposited - shares;
        _epochs[id].depositedShares -= shares;
        emit DepositWithdrawn(id, msg.sender, shares);
        if (!fund.transfer(msg.sender, shares)) revert TransferFailed();
    }

    // ---- The epoch ----

    /// @notice Starts the pending epoch once the one before it is final: the strike is set from the
    ///         latest NAV record (at most an hour old) and expiry is EPOCH_DURATION from now.
    function startEpoch() external nonReentrant returns (uint256 id) {
        uint256 previous = lastStartedEpoch;
        if (previous != 0) {
            EpochStatus status = _epochs[previous].status;
            if (status != EpochStatus.Settled && status != EpochStatus.Voided) revert PreviousEpochOpen();
        }
        id = pendingEpoch;
        Epoch storage e = _epochs[id];
        if (e.depositedShares == 0) revert NothingDeposited();
        (uint256 nav, uint64 effectiveAt) = fund.currentNav();
        uint256 strike = strikeFor(nav);
        uint64 expiry = uint64(block.timestamp + EPOCH_DURATION);
        uint256 premium = premiumPerShare(nav, strike, EPOCH_DURATION);
        e.status = EpochStatus.Live;
        e.startedAt = uint64(block.timestamp);
        e.expiry = expiry;
        e.startNavEffectiveAt = effectiveAt;
        e.startNavMicros = nav;
        e.strikeMicros = strike;
        e.startPremiumMicros = premium;
        lastStartedEpoch = id;
        pendingEpoch = id + 1;
        emit EpochStarted(id, nav, effectiveAt, strike, expiry, premium, e.depositedShares);
    }

    // ---- Buyers ----

    /// @notice Buys `shares` calls on the live epoch for demo dollars (approved to this desk), at
    ///         the Black–Scholes price now. Reverts if that costs more than `maxPremiumMicros`.
    function buyCalls(uint256 shares, uint256 maxPremiumMicros) external nonReentrant returns (uint256 premiumMicros) {
        uint256 navMicros;
        uint64 navEffectiveAt;
        (, premiumMicros, navMicros, navEffectiveAt) = quote(shares);
        if (premiumMicros > maxPremiumMicros) revert SlippageExceeded(premiumMicros);
        uint256 id = lastStartedEpoch;
        Epoch storage e = _epochs[id];
        e.soldShares += shares;
        e.premiumsMicros += premiumMicros;
        callsOf[id][msg.sender] += shares;
        premiumPaidOf[id][msg.sender] += premiumMicros;
        emit CallsBought(id, msg.sender, shares, premiumMicros, navMicros, navEffectiveAt);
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
        e.payoutShares = payoutFor(e.soldShares, e.strikeMicros, e.settlementNavMicros);
        e.status = EpochStatus.Settled;
        emit EpochSettled(id, e.settlementNavMicros, e.settlementEffectiveAt, e.payoutShares, e.premiumsMicros);
    }

    /// @notice Voids an epoch that no settlement record reached within VOID_AFTER of expiry:
    ///         buyers get their premiums back and depositors all of their shares.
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

    /// @notice Pays out what the caller has in a settled or voided epoch, as a depositor and as a buyer.
    function claim(uint256 id) external nonReentrant returns (uint256 shares, uint256 dollars) {
        (shares, dollars) = _claim(id);
        emit Claimed(id, msg.sender, shares, dollars, false);
        if (shares != 0 && !fund.transfer(msg.sender, shares)) revert TransferFailed();
        if (dollars != 0 && !dollar.transfer(msg.sender, dollars)) revert TransferFailed();
    }

    /// @notice Claims as claim() does, but deposits the MAG7 for the pending epoch instead of
    ///         sending it; the demo dollars are sent.
    function claimAndDeposit(uint256 id) external nonReentrant returns (uint256 shares, uint256 dollars) {
        (shares, dollars) = _claim(id);
        uint256 next = pendingEpoch;
        if (shares != 0) {
            depositOf[next][msg.sender] += shares;
            _epochs[next].depositedShares += shares;
            emit Deposited(next, msg.sender, shares);
        }
        emit Claimed(id, msg.sender, shares, dollars, true);
        if (dollars != 0 && !dollar.transfer(msg.sender, dollars)) revert TransferFailed();
    }

    function _claim(uint256 id) private returns (uint256 shares, uint256 dollars) {
        EpochStatus status = _epochs[id].status;
        if (status != EpochStatus.Settled && status != EpochStatus.Voided) revert EpochNotFinal();
        if (claimed[id][msg.sender]) revert AlreadyClaimed();
        (shares, dollars) = claimable(id, msg.sender);
        if (shares == 0 && dollars == 0) revert NothingToClaim();
        claimed[id][msg.sender] = true;
    }

    function _ceilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        return (a + b - 1) / b;
    }
}

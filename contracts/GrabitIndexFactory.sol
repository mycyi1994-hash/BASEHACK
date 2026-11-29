// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {GrabitFeedNav} from "./GrabitFeedNav.sol";

/// @title GrabitIndexFactory
/// @notice Anyone can create their own index of Coinbase tokenized stocks on Base and get an on-chain,
///         Chainlink-compatible price for it. `createIndex` takes up to ten constituents from an
///         allowlist of NAV feeds fixed at deployment (the Coinbase NAV feeds) and their weights, fixes
///         the units of one index share from the feeds' current answers so that the index starts at
///         100.00000000 USD, and deploys a `GrabitFeedNav` that serves the index's NAV per share as an
///         `AggregatorV3Interface` feed from then on. The factory has no owner, no setters and no
///         pause; an index never changes (a new weighting is a new index).
/// @dev Units use exactly the app's arithmetic (`fixBasket` in lib/stocks/basket.ts): each answer
///      (8 decimals) is truncated to micro-dollars, `priceMicros = answer / 100`, and
///      `unitsWad = 100_000_000 × weightBps × 1e18 / (10_000 × priceMicros)`, rounded down, so the
///      app computes the same units from the same reads.
///
///      Rounding. The index's NAV right after creation is Σ floor(unitsWad × answer / 1e18) in 8
///      decimals (GrabitFeedNav's own arithmetic). The truncation of the answer to micros can only
///      lower the price used, which raises the units, and the floors can only lower the value, so
///      `launchNav` lies in [LAUNCH_NAV - n, LAUNCH_NAV + Σ ceil(LAUNCH_NAV × weight_i / 10_000 /
///      priceMicros_i)], n the number of constituents: for prices above $1 that is under 10^-4 USD
///      above, and a few 10^-8 below. The exact value is in the IndexCreated event.
///
///      Every constituent must answer at creation with GrabitFeedNav's checks (8 decimals, a
///      positive answer, `updatedAt` set, not in the future and at most MAX_FEED_AGE old, a complete
///      round): the new index's `navStatus()` must be Ok or the creation reverts. The feeds freeze
///      outside US market hours, so after a long weekend creation waits for the next update.
contract GrabitIndexFactory {
    /// @notice The index's NAV per share at creation, 8 decimals: 100.00000000 USD.
    int256 public constant LAUNCH_NAV = 100e8;
    /// @notice The same in micro-dollars, as the app fixes it.
    uint256 public constant LAUNCH_NAV_MICROS = 100e6;
    /// @notice The oldest feed update an index accepts, in seconds: 24 h 15 min, the app's FEED_MAX_AGE_MS.
    uint256 public constant MAX_FEED_AGE = 87_300;
    uint256 public constant MAX_CONSTITUENTS = 10;
    uint256 public constant MAX_ALLOWED_FEEDS = 32;
    uint256 public constant MAX_PAGE = 100;
    uint256 public constant MAX_NAME_BYTES = 64;
    uint256 public constant MAX_SYMBOL_BYTES = 16;
    uint8 public constant FEED_DECIMALS = 8;
    uint256 private constant BPS = 10_000;
    uint256 private constant WAD = 1e18;
    uint256 private constant ANSWER_PER_MICRO = 100;

    struct IndexInfo {
        address creator;
        uint64 createdAt;
        string name;
        string symbol;
        /// The weights at creation, in the order of the index's constituents.
        uint16[] weightsBps;
    }

    address[] private allowed;
    mapping(address feed => string description) private descriptionOf;
    address[] private indexes;
    mapping(address creator => address[] created) private createdBy;
    mapping(address index => IndexInfo) private info;
    /// @notice How many indexes each creator has made; part of the CREATE2 salt.
    mapping(address creator => uint256 count) public creatorNonce;

    event IndexCreated(
        address indexed index,
        address indexed creator,
        string name,
        string symbol,
        address[] feeds,
        uint16[] weightsBps,
        uint256[] unitsWad,
        int256 launchNav
    );

    error InvalidAllowlist();
    error WrongFeedDecimals(address feed);
    error WrongFeedDescription(address feed, string actual);
    error InvalidName();
    error InvalidSymbol();
    error InvalidConstituentCount();
    error LengthMismatch();
    error FeedNotAllowed(address feed);
    error DuplicateFeed(address feed);
    error ZeroWeight(uint256 index);
    error WeightsDoNotSum(uint256 total);
    error FeedUnreadable(address feed);
    error NonPositiveAnswer(address feed);
    error PriceTooSmall(address feed);
    error UnitsOutOfRange(address feed);
    error FeedNotUsable(address feed, GrabitFeedNav.Status status);
    error IndexOutOfRange();
    error PageTooLarge();

    /// @param feeds The NAV feeds indexes may use, each with 8 decimals.
    /// @param descriptions What each feed's `description()` returns, checked here and again by every index.
    constructor(address[] memory feeds, string[] memory descriptions) {
        uint256 count = feeds.length;
        if (count == 0 || count > MAX_ALLOWED_FEEDS || descriptions.length != count) revert InvalidAllowlist();
        for (uint256 i = 0; i < count; ++i) {
            address feed = feeds[i];
            if (feed.code.length == 0 || bytes(descriptions[i]).length == 0) revert InvalidAllowlist();
            if (bytes(descriptionOf[feed]).length != 0) revert DuplicateFeed(feed);
            (bool ok, bytes memory data) = feed.staticcall(abi.encodeWithSignature("decimals()"));
            if (!ok || data.length < 32 || abi.decode(data, (uint256)) != FEED_DECIMALS) revert WrongFeedDecimals(feed);
            string memory actual = IDescribedFeed(feed).description();
            if (keccak256(bytes(actual)) != keccak256(bytes(descriptions[i]))) revert WrongFeedDescription(feed, actual);
            descriptionOf[feed] = actual;
            allowed.push(feed);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Creating an index

    /// @notice Creates an index of `feeds` weighted by `weightsBps` (which sum to 10,000) and returns
    ///         its feed, a GrabitFeedNav whose NAV starts at LAUNCH_NAV.
    /// @param name 1 to 64 bytes; the index feed's description is "<name> / USD".
    /// @param symbol Up to 16 bytes; may be empty.
    function createIndex(string memory name, string memory symbol, address[] memory feeds, uint16[] memory weightsBps)
        external
        returns (address index)
    {
        if (bytes(name).length == 0 || bytes(name).length > MAX_NAME_BYTES) revert InvalidName();
        if (bytes(symbol).length > MAX_SYMBOL_BYTES) revert InvalidSymbol();
        (uint256[] memory unitsWad, string[] memory expected) = _prepare(feeds, weightsBps);

        index = address(_deploy(feeds, unitsWad, expected, name));
        int256 launchNav = _launchNav(index, feeds);
        info[index] = IndexInfo({creator: msg.sender, createdAt: uint64(block.timestamp), name: name, symbol: symbol, weightsBps: weightsBps});
        indexes.push(index);
        createdBy[msg.sender].push(index);
        emit IndexCreated(index, msg.sender, name, symbol, feeds, weightsBps, unitsWad, launchNav);
    }

    /// Checks the constituents and weights, and fixes the units from the feeds' current answers.
    function _prepare(address[] memory feeds, uint16[] memory weightsBps)
        private
        view
        returns (uint256[] memory unitsWad, string[] memory expected)
    {
        uint256 count = feeds.length;
        if (count == 0 || count > MAX_CONSTITUENTS) revert InvalidConstituentCount();
        if (weightsBps.length != count) revert LengthMismatch();
        unitsWad = new uint256[](count);
        expected = new string[](count);
        uint256 total = 0;
        for (uint256 i = 0; i < count; ++i) {
            address feed = feeds[i];
            if (bytes(descriptionOf[feed]).length == 0) revert FeedNotAllowed(feed);
            for (uint256 j = 0; j < i; ++j) {
                if (feeds[j] == feed) revert DuplicateFeed(feed);
            }
            if (weightsBps[i] == 0) revert ZeroWeight(i);
            total += weightsBps[i];
            expected[i] = descriptionOf[feed];
            unitsWad[i] = _units(feed, weightsBps[i]);
        }
        if (total != BPS) revert WeightsDoNotSum(total);
    }

    /// GrabitFeedNav's own checks of every feed (fresh, positive, a complete round, 8 decimals) on the new index.
    function _launchNav(address index, address[] memory feeds) private view returns (int256 launchNav) {
        (int256 nav,, GrabitFeedNav.Status status, uint256 failing,) = GrabitFeedNav(index).navStatus();
        if (status != GrabitFeedNav.Status.Ok) revert FeedNotUsable(feeds[failing], status);
        return nav;
    }

    /// Deploys the index feed at the creator's next CREATE2 salt. Index feeds take no OracleRegistry
    /// (see GrabitFeedNav): the allowlist names feeds, not tokens, and an index is a price, not a fund.
    function _deploy(address[] memory feeds, uint256[] memory unitsWad, string[] memory expected, string memory name)
        private
        returns (GrabitFeedNav)
    {
        bytes32 salt = keccak256(abi.encode(msg.sender, creatorNonce[msg.sender]++));
        return new GrabitFeedNav{salt: salt}(feeds, unitsWad, expected, _feedDescription(name), MAX_FEED_AGE, address(0), new address[](0));
    }

    /// @notice The address `createIndex` deploys to for `creator`'s `nonce`-th index with these
    ///         constructor arguments (the units come from the feeds at that block, so only an index's
    ///         own event data reproduces it). Lets anyone check that an index came from this factory.
    function computeIndexAddress(address creator, uint256 nonce, address[] calldata feeds, uint256[] calldata unitsWad, string calldata name)
        external
        view
        returns (address)
    {
        string[] memory expected = new string[](feeds.length);
        for (uint256 i = 0; i < feeds.length; ++i) {
            expected[i] = descriptionOf[feeds[i]];
        }
        bytes memory initCode = abi.encodePacked(
            type(GrabitFeedNav).creationCode, abi.encode(feeds, unitsWad, expected, _feedDescription(name), MAX_FEED_AGE, address(0), new address[](0))
        );
        bytes32 salt = keccak256(abi.encode(creator, nonce));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, keccak256(initCode))))));
    }

    // ---------------------------------------------------------------------------------------------
    // Views

    /// @notice The feeds indexes may use, in allowlist order.
    function allowedFeeds() external view returns (address[] memory) {
        return allowed;
    }

    /// @notice The pinned description of an allowed feed; empty for any other address.
    function feedDescription(address feed) external view returns (string memory) {
        return descriptionOf[feed];
    }

    function isAllowedFeed(address feed) external view returns (bool) {
        return bytes(descriptionOf[feed]).length != 0;
    }

    function indexCount() external view returns (uint256) {
        return indexes.length;
    }

    function indexAt(uint256 position) external view returns (address) {
        if (position >= indexes.length) revert IndexOutOfRange();
        return indexes[position];
    }

    function isIndex(address index) external view returns (bool) {
        return info[index].creator != address(0);
    }

    /// @notice Who created an index, when, its name, symbol and weights; a zero creator for any other
    ///         address. With `indexCount`/`indexAt` and the index's own `constituent(i)`, an app can list
    ///         every index from views alone, where an RPC serves no event logs.
    function indexInfo(address index) external view returns (IndexInfo memory) {
        return info[index];
    }

    function indexCountBy(address creator) external view returns (uint256) {
        return createdBy[creator].length;
    }

    /// @notice Up to `limit` (at most MAX_PAGE) of `creator`'s indexes from `offset`, oldest first.
    function indexesBy(address creator, uint256 offset, uint256 limit) external view returns (address[] memory page) {
        if (limit > MAX_PAGE) revert PageTooLarge();
        address[] storage all = createdBy[creator];
        if (offset >= all.length) return new address[](0);
        uint256 end = offset + limit > all.length ? all.length : offset + limit;
        page = new address[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            page[i - offset] = all[i];
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Internals

    /// Units of `feed` per index share for `weightBps` of LAUNCH_NAV at its current answer, as the app fixes them.
    function _units(address feed, uint256 weightBps) private view returns (uint256 unitsWad) {
        (bool ok, bytes memory data) = feed.staticcall(abi.encodeWithSignature("latestRoundData()"));
        if (!ok || data.length < 160) revert FeedUnreadable(feed);
        (, int256 answer,,,) = abi.decode(data, (uint256, int256, uint256, uint256, uint256));
        if (answer <= 0) revert NonPositiveAnswer(feed);
        uint256 priceMicros = uint256(answer) / ANSWER_PER_MICRO;
        if (priceMicros == 0) revert PriceTooSmall(feed);
        unitsWad = (LAUNCH_NAV_MICROS * weightBps * WAD) / (BPS * priceMicros);
        // GrabitFeedNav refuses zero units and more than 96 bits; say which feed it was.
        if (unitsWad == 0 || unitsWad > type(uint96).max) revert UnitsOutOfRange(feed);
    }

    function _feedDescription(string memory name) private pure returns (string memory) {
        return string.concat(name, " / USD");
    }
}

interface IDescribedFeed {
    function description() external view returns (string memory);
}

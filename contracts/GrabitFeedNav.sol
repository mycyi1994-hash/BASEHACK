// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title GrabitFeedNav
/// @notice A basket's NAV per share computed on chain from its constituents' Chainlink price feeds,
///         in the AggregatorV3Interface shape, so any protocol on Base that reads a Chainlink price
///         can read the basket. For MAG7 the constituents are the seven Coinbase tokenized stocks and
///         their Coinbase NAV feeds ("Coinbase <TICKER>", 8 decimals, the answer already includes the
///         token's multiplier); the units are those of the app's basket fixing (lib/stocks/basket.ts).
///         It has no owner, no setters and no pause: the constituents, units and staleness limit are
///         fixed at deployment, and a rebalance is a new deployment.
/// @dev NAV = Σ floor(unitsWad_i × answer_i / 1e18) in 8 decimals, rounded down per holding exactly
///      as the app's `basketNavMicros` rounds. `unitsWad` is whole-token units per share with 18
///      decimals, the same number the app fixes, so the same units give the same NAV.
///
///      Every read checks each feed: the call succeeds and returns a full round, `decimals()` is
///      still 8, the answer is positive, `updatedAt` is set, not in the future and at most
///      `maxFeedAge` old, and `answeredInRound >= roundId`. Any failure reverts the
///      AggregatorV3 reads with a custom error; `navStatus()` reports it as a reason code instead.
///
///      Rounds. The round ID is the sum of the constituents' own round IDs. Each feed's round ID only
///      grows (Chainlink proxies put the phase in the high bits), so the sum grows whenever any
///      constituent moves to a new round and stays put otherwise: one round ID is one set of
///      constituent answers. Only the latest round is on chain; `getRoundData` for any other ID
///      reverts with NoDataPresent, as GrabitNavFeed does.
///
///      Time. `startedAt` and `updatedAt` are the OLDEST constituent `updatedAt`, so a consumer's own
///      staleness check on `updatedAt` is at least as strict as it would be on every feed. Feeds
///      update on a 0.5% move or a 24-hour heartbeat in US market hours and freeze outside them, so
///      `updatedAt` is often hours old while the answer is current; this contract's own limit is
///      `maxFeedAge` (24 h 15 min for MAG7, the app's FEED_MAX_AGE_MS).
///
///      Pause. Optionally (`oracleRegistry` not zero) every read also asks Coinbase's OracleRegistry
///      on Base (0x3f3E8cf41cdd3b1D118c16471aB0113DfDDd5CaD, source verified on Sourcify), which the
///      Coinbase NAV feeds read, for each constituent token: `getOracleParams(token)` returns
///      `(uint256 multiplier, bool paused)`, `paused` being the operator's flag that suspends the
///      feed while a corporate action is in flight. A paused constituent is reported as
///      ConstituentPaused, and a registry that reverts or answers malformed data as
///      RegistryCallFailed: the feed then still answers its last value, which must not be used.
///      The registry and the tokens are fixed at deployment like everything else.
contract GrabitFeedNav {
    uint8 public constant decimals = 8;
    uint256 public constant version = 1;
    uint256 public constant MAX_CONSTITUENTS = 32;
    uint256 private constant WAD = 1e18;

    /// @notice Why `navStatus()` gives no NAV; Ok when it gives one.
    enum Status {
        Ok,
        FeedCallFailed,
        WrongDecimals,
        NonPositiveAnswer,
        NoUpdateTime,
        UpdateInFuture,
        StaleFeed,
        IncompleteRound,
        AnswerTooLarge,
        RoundIdOverflow,
        ConstituentPaused,
        RegistryCallFailed
    }

    /// One slot per constituent: the feed and its units, which fit 96 bits (79 billion tokens per share).
    struct Constituent {
        address feed;
        uint96 unitsWad;
    }

    Constituent[] private constituents;
    /// The constituents' tokens, in the order of `constituents`; empty without a registry.
    address[] private tokens;
    uint256 public immutable maxFeedAge;
    /// Coinbase's OracleRegistry, asked for each token's pause flag; zero for no pause check.
    address public immutable oracleRegistry;
    string public description;

    error InvalidConstituentCount();
    error LengthMismatch();
    error InvalidAddress();
    error DuplicateFeed(address feed);
    error InvalidUnits(uint256 index);
    error InvalidMaxFeedAge();
    error WrongDescription(address feed, string actual);
    error IndexOutOfRange();
    error NoDataPresent();
    error FeedCallFailed(uint256 index, address feed);
    error WrongDecimals(uint256 index, address feed);
    error NonPositiveAnswer(uint256 index, address feed);
    error NoUpdateTime(uint256 index, address feed);
    error UpdateInFuture(uint256 index, address feed);
    error StaleFeed(uint256 index, address feed);
    error IncompleteRound(uint256 index, address feed);
    error AnswerTooLarge(uint256 index, address feed);
    error RoundIdOverflow();
    error InvalidRegistry();
    error ConstituentPaused(uint256 index, address token);
    error RegistryCallFailed(uint256 index, address token);

    /// @param feeds The constituents' price feeds, each with 8 decimals.
    /// @param unitsWad Whole-token units per share, 18 decimals, in the order of `feeds`.
    /// @param expectedDescriptions What each feed's `description()` must return, checked here so a
    ///        wrong address cannot be deployed; pass an empty array to skip the check.
    /// @param navDescription This feed's own description, e.g. "Grabit MAG7 / USD".
    /// @param feedMaxAge The oldest `updatedAt` accepted from any feed, in seconds.
    /// @param registry Coinbase's OracleRegistry, or zero for no pause check.
    /// @param constituentTokens Each feed's token, in the order of `feeds`, when `registry` is set;
    ///        empty otherwise. The registry must answer `getOracleParams` for each one here.
    constructor(
        address[] memory feeds,
        uint256[] memory unitsWad,
        string[] memory expectedDescriptions,
        string memory navDescription,
        uint256 feedMaxAge,
        address registry,
        address[] memory constituentTokens
    ) {
        uint256 count = feeds.length;
        if (count == 0 || count > MAX_CONSTITUENTS) revert InvalidConstituentCount();
        if (unitsWad.length != count) revert LengthMismatch();
        if (expectedDescriptions.length != 0 && expectedDescriptions.length != count) revert LengthMismatch();
        if (feedMaxAge == 0) revert InvalidMaxFeedAge();
        if (registry == address(0) ? constituentTokens.length != 0 : constituentTokens.length != count) revert LengthMismatch();
        if (registry != address(0) && registry.code.length == 0) revert InvalidRegistry();
        for (uint256 i = 0; i < count; ++i) {
            address feed = feeds[i];
            if (feed == address(0) || feed.code.length == 0) revert InvalidAddress();
            for (uint256 j = 0; j < i; ++j) {
                if (feeds[j] == feed) revert DuplicateFeed(feed);
            }
            if (unitsWad[i] == 0 || unitsWad[i] > type(uint96).max) revert InvalidUnits(i);
            if (!_hasFeedDecimals(feed)) revert WrongDecimals(i, feed);
            if (expectedDescriptions.length != 0) {
                string memory actual = IAggregatorV3(feed).description();
                if (keccak256(bytes(actual)) != keccak256(bytes(expectedDescriptions[i]))) revert WrongDescription(feed, actual);
            }
            constituents.push(Constituent({feed: feed, unitsWad: uint96(unitsWad[i])}));
        }
        for (uint256 i = 0; i < constituentTokens.length; ++i) {
            address token = constituentTokens[i];
            if (token == address(0)) revert InvalidAddress();
            for (uint256 j = 0; j < i; ++j) {
                if (constituentTokens[j] == token) revert InvalidAddress();
            }
            // A token the registry cannot answer for is a wrong address, refused here.
            if (_pauseStatus(registry, token) == Status.RegistryCallFailed) revert RegistryCallFailed(i, token);
            tokens.push(token);
        }
        maxFeedAge = feedMaxAge;
        oracleRegistry = registry;
        description = navDescription;
    }

    function constituentCount() external view returns (uint256) {
        return constituents.length;
    }

    function constituent(uint256 index) external view returns (address feed, uint256 unitsWad) {
        if (index >= constituents.length) revert IndexOutOfRange();
        Constituent memory entry = constituents[index];
        return (entry.feed, entry.unitsWad);
    }

    /// @notice The token whose pause flag the registry is asked for; zero without a registry.
    function constituentToken(uint256 index) external view returns (address) {
        if (index >= constituents.length) revert IndexOutOfRange();
        return tokens.length == 0 ? address(0) : tokens[index];
    }

    /// @notice The NAV without reverting, for UIs and keepers. On any failure `nav`, `roundId` and
    ///         `oldestUpdatedAt` are 0, `status` says why and `index` is the first constituent that
    ///         failed (0 for RoundIdOverflow, which concerns them all). With a registry, each
    ///         constituent's pause flag is read before its feed.
    function navStatus()
        public
        view
        returns (int256 nav, uint256 oldestUpdatedAt, Status status, uint256 index, uint80 roundId)
    {
        uint256 count = constituents.length;
        uint256 total = 0;
        uint256 roundSum = 0;
        bool checkPause = oracleRegistry != address(0);
        oldestUpdatedAt = type(uint256).max;
        for (uint256 i = 0; i < count; ++i) {
            if (checkPause) {
                Status pause = _pauseStatus(oracleRegistry, tokens[i]);
                if (pause != Status.Ok) return (0, 0, pause, i, 0);
            }
            Constituent memory entry = constituents[i];
            (Status feedStatus, uint256 answer, uint256 updatedAt, uint256 feedRoundId) = _readFeed(entry);
            if (feedStatus != Status.Ok) return (0, 0, feedStatus, i, 0);
            // unitsWad < 2^96 and answer <= max / unitsWad, so every term is below 2^256 / 1e18 and
            // the sum of at most 32 terms cannot overflow, nor exceed int256.
            total += (uint256(entry.unitsWad) * answer) / WAD;
            roundSum += feedRoundId;
            if (updatedAt < oldestUpdatedAt) oldestUpdatedAt = updatedAt;
        }
        if (roundSum > type(uint80).max) return (0, 0, Status.RoundIdOverflow, 0, 0);
        return (int256(total), oldestUpdatedAt, Status.Ok, 0, uint80(roundSum));
    }

    function latestRoundData()
        public
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        (int256 nav, uint256 oldestUpdatedAt, Status status, uint256 index, uint80 round) = navStatus();
        if (status != Status.Ok) _revertFor(status, index);
        return (round, nav, oldestUpdatedAt, oldestUpdatedAt, round);
    }

    /// @notice The latest round only; any other round ID reverts with NoDataPresent.
    function getRoundData(uint80 requestedRoundId)
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        (roundId, answer, startedAt, updatedAt, answeredInRound) = latestRoundData();
        if (requestedRoundId != roundId) revert NoDataPresent();
    }

    // The older AggregatorInterface reads, still used by some integrations.
    function latestAnswer() external view returns (int256 answer) {
        (, answer, , , ) = latestRoundData();
    }

    function latestTimestamp() external view returns (uint256 updatedAt) {
        (, , , updatedAt, ) = latestRoundData();
    }

    function latestRound() external view returns (uint256) {
        (uint80 roundId, , , , ) = latestRoundData();
        return roundId;
    }

    /// Reads and checks one feed with low-level calls, so a revert or a malformed answer becomes a
    /// status instead of reverting `navStatus()`.
    function _readFeed(Constituent memory entry)
        private
        view
        returns (Status status, uint256 answer, uint256 updatedAt, uint256 roundId)
    {
        (bool success, bytes memory data) = entry.feed.staticcall(abi.encodeCall(IAggregatorV3.latestRoundData, ()));
        if (!success || data.length < 160) return (Status.FeedCallFailed, 0, 0, 0);
        if (!_hasFeedDecimals(entry.feed)) return (Status.WrongDecimals, 0, 0, 0);
        // Decoded as full words so an out-of-range uint80 is a status here, not a decoding revert.
        (uint256 feedRoundId, int256 feedAnswer, , uint256 feedUpdatedAt, uint256 answeredInRound) =
            abi.decode(data, (uint256, int256, uint256, uint256, uint256));
        if (feedRoundId > type(uint80).max || answeredInRound > type(uint80).max) return (Status.FeedCallFailed, 0, 0, 0);
        if (feedAnswer <= 0) return (Status.NonPositiveAnswer, 0, 0, 0);
        if (feedUpdatedAt == 0) return (Status.NoUpdateTime, 0, 0, 0);
        if (feedUpdatedAt > block.timestamp) return (Status.UpdateInFuture, 0, 0, 0);
        if (block.timestamp - feedUpdatedAt > maxFeedAge) return (Status.StaleFeed, 0, 0, 0);
        // An answeredInRound below the round ID is an answer carried over from an earlier round. OCR
        // feeds always report the two equal (all seven MAG7 feeds did on the fork run), so this only
        // refuses a feed that has stopped producing fresh rounds.
        if (answeredInRound < feedRoundId) return (Status.IncompleteRound, 0, 0, 0);
        if (uint256(feedAnswer) > type(uint256).max / entry.unitsWad) return (Status.AnswerTooLarge, 0, 0, 0);
        return (Status.Ok, uint256(feedAnswer), feedUpdatedAt, feedRoundId);
    }

    /// Asks the registry for `token`'s pause flag with a low-level call: Ok, ConstituentPaused, or
    /// RegistryCallFailed for a revert, a short answer or a flag that is not a bool.
    function _pauseStatus(address registry, address token) private view returns (Status) {
        (bool success, bytes memory data) = registry.staticcall(abi.encodeCall(IOracleRegistry.getOracleParams, (token)));
        if (!success || data.length < 64) return Status.RegistryCallFailed;
        (, uint256 paused) = abi.decode(data, (uint256, uint256));
        if (paused > 1) return Status.RegistryCallFailed;
        return paused == 1 ? Status.ConstituentPaused : Status.Ok;
    }

    /// True when `decimals()` answers exactly 8 in a full word.
    function _hasFeedDecimals(address feed) private view returns (bool) {
        (bool success, bytes memory data) = feed.staticcall(abi.encodeCall(IAggregatorV3.decimals, ()));
        return success && data.length >= 32 && abi.decode(data, (uint256)) == decimals;
    }

    function _revertFor(Status status, uint256 index) private view {
        if (status == Status.RoundIdOverflow) revert RoundIdOverflow();
        if (status == Status.ConstituentPaused) revert ConstituentPaused(index, tokens[index]);
        if (status == Status.RegistryCallFailed) revert RegistryCallFailed(index, tokens[index]);
        address feed = constituents[index].feed;
        if (status == Status.FeedCallFailed) revert FeedCallFailed(index, feed);
        if (status == Status.WrongDecimals) revert WrongDecimals(index, feed);
        if (status == Status.NonPositiveAnswer) revert NonPositiveAnswer(index, feed);
        if (status == Status.NoUpdateTime) revert NoUpdateTime(index, feed);
        if (status == Status.UpdateInFuture) revert UpdateInFuture(index, feed);
        if (status == Status.StaleFeed) revert StaleFeed(index, feed);
        if (status == Status.IncompleteRound) revert IncompleteRound(index, feed);
        revert AnswerTooLarge(index, feed);
    }
}

/// Coinbase's OracleRegistry on Base, as its verified source declares it (src/interfaces/IOracleRegistry.sol).
interface IOracleRegistry {
    function getOracleParams(address token) external view returns (uint256 multiplier, bool paused);
}

/// The subset of Chainlink's AggregatorV3Interface this contract reads.
interface IAggregatorV3 {
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

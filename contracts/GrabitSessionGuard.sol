// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title GrabitSessionGuard
/// @notice Any Chainlink `AggregatorV3Interface` feed (a Coinbase tokenized-stock NAV feed, a
///         `GrabitFeedNav` basket, ...) together with whether the US equity session is open, computed
///         on chain. Base's tokenized-stocks docs warn never to settle or liquidate against a frozen
///         feed, and the Coinbase NAV feeds freeze outside US market hours. A consumer that wants the
///         rule enforced reads `latestRoundData()`, which reverts `MarketClosed` while the session is
///         closed; one that only wants to know reads `isSessionOpen()` / `sessionStatus()` and the
///         price through `latestRoundDataUnchecked()`.
///
///         The session is the one the app records in (lib/stocks/market-session.ts): Monday to
///         Friday, 04:00 to 20:00 America/New_York (pre-market through after-hours), except NYSE
///         full-day holidays. NYSE's early closes (13:00 on some days) keep the full window, as in
///         the app. It has no owner, no setters and no pause.
/// @dev New York time is computed from `block.timestamp` with the US daylight-saving rule in force
///      since 2007: EDT (UTC-4) from the second Sunday of March at 02:00 local (07:00 UTC) to the
///      first Sunday of November at 02:00 local (06:00 UTC), EST (UTC-5) otherwise. Dates come from
///      days since 1970-01-01 with Howard Hinnant's civil-from-days algorithm.
///
///      The NYSE full-day holidays for 2026 and 2027 are constants (NYSE's own list, recorded in
///      fixtures/base-tokenized-stocks/nyse-holidays.json; the same table as the app's
///      NYSE_HOLIDAYS, and the tests check every hour of both years against the app's function).
///      Outside those two New York calendar years, i.e. from 2028-01-01 00:00 New York time
///      (2028-01-01T05:00:00Z) on, and before 2026, the guard reports `CalendarExpired`: closed, with
///      no next open. It fails closed, like the app; a later calendar is a new deployment.
contract GrabitSessionGuard {
    /// @notice The session at a moment. BeforeOpen and AfterClose are a trading day outside 04:00-20:00.
    enum SessionState {
        Open,
        Weekend,
        Holiday,
        BeforeOpen,
        AfterClose,
        CalendarExpired
    }

    /// @notice The strict reads refuse while the session is closed. `nextOpen` is 0 when none is known.
    error MarketClosed(SessionState state, uint256 nextOpen);
    error InvalidFeed();

    uint256 public constant version = 1;

    uint256 private constant DAY = 86_400;
    uint256 private constant HOUR = 3_600;
    /// @notice The session's opening and closing minute of the New York day.
    uint256 public constant OPEN_MINUTE = 4 * 60;
    uint256 public constant CLOSE_MINUTE = 20 * 60;
    /// @notice The New York calendar the guard carries, in days since 1970-01-01: 2026-01-01 to 2027-12-31.
    uint256 public constant FIRST_CALENDAR_DAY = 20_454;
    uint256 public constant LAST_CALENDAR_DAY = 21_183;
    /// @notice From this instant (2028-01-01 00:00 New York, EST) the guard reports CalendarExpired.
    uint256 public constant CALENDAR_END = 1_830_315_600;

    /// @notice The feed this guard serves.
    IAggregatorV3Full public immutable feed;

    constructor(address feed_) {
        if (feed_.code.length == 0) revert InvalidFeed();
        feed = IAggregatorV3Full(feed_);
        // A feed that cannot answer decimals() is not an aggregator.
        feed.decimals();
    }

    // ---------------------------------------------------------------------------------------------
    // Session

    /// @notice Whether the US equity session is open now. Computes the state alone (no next open or
    ///         close), so a contract that asks on every call, such as a Uniswap v4 hook on every swap,
    ///         pays as little as it can.
    function isSessionOpen() external view returns (bool) {
        (SessionState state,,) = _stateAt(block.timestamp);
        return state == SessionState.Open;
    }

    /// @notice The session now: its state, when it next opens (today's open while open; 0 when none
    ///         is known within the calendar) and, while open, when it closes (else 0).
    function sessionStatus() external view returns (SessionState state, uint256 nextOpen, uint256 closesAt) {
        return sessionStatusAt(block.timestamp);
    }

    /// @notice The session at any unix time, so a keeper or UI can ask about another moment.
    function sessionStatusAt(uint256 timestamp)
        public
        pure
        returns (SessionState state, uint256 nextOpen, uint256 closesAt)
    {
        uint256 day;
        uint256 minute;
        (state, day, minute) = _stateAt(timestamp);
        if (state == SessionState.CalendarExpired) return (state, 0, 0);
        if (state == SessionState.Open) return (state, _instant(day, OPEN_MINUTE), _instant(day, CLOSE_MINUTE));
        return (state, _nextOpen(day, minute), 0);
    }

    /// The session's state at `timestamp`, with the New York day and minute it was computed from.
    function _stateAt(uint256 timestamp) private pure returns (SessionState state, uint256 day, uint256 minute) {
        (day, minute) = _newYork(timestamp);
        if (day < FIRST_CALENDAR_DAY || day > LAST_CALENDAR_DAY) return (SessionState.CalendarExpired, day, minute);
        uint256 weekday = (day + 4) % 7; // 1970-01-01 was a Thursday; 0 is Sunday.
        if (weekday == 0 || weekday == 6) return (SessionState.Weekend, day, minute);
        if (_isHoliday(day)) return (SessionState.Holiday, day, minute);
        if (minute < OPEN_MINUTE) return (SessionState.BeforeOpen, day, minute);
        state = minute < CLOSE_MINUTE ? SessionState.Open : SessionState.AfterClose;
    }

    /// @notice Whether a New York calendar day (days since 1970-01-01) is an NYSE full-day holiday.
    function isHoliday(uint256 day) external pure returns (bool) {
        return _isHoliday(day);
    }

    // ---------------------------------------------------------------------------------------------
    // AggregatorV3Interface

    function decimals() external view returns (uint8) {
        return feed.decimals();
    }

    /// @notice The feed's own description, unchanged, so a consumer's description check still holds.
    function description() external view returns (string memory) {
        return feed.description();
    }

    /// @notice The feed's latest round, only while the US session is open; reverts MarketClosed otherwise.
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        (SessionState state, uint256 nextOpen,) = sessionStatusAt(block.timestamp);
        if (state != SessionState.Open) revert MarketClosed(state, nextOpen);
        return feed.latestRoundData();
    }

    /// @notice The feed's latest round whatever the session, for consumers that check it themselves.
    function latestRoundDataUnchecked()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        return feed.latestRoundData();
    }

    /// @notice A past round of the feed, unchanged and not gated: history is not a current price.
    function getRoundData(uint80 roundId_)
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        return feed.getRoundData(roundId_);
    }

    // ---------------------------------------------------------------------------------------------
    // Calendar arithmetic

    /// The New York calendar day (days since 1970-01-01) and minute of the day at `timestamp`.
    function _newYork(uint256 timestamp) private pure returns (uint256 day, uint256 minute) {
        uint256 offset = _isDaylightTime(timestamp) ? 4 * HOUR : 5 * HOUR;
        // Before 1970-01-01 05:00Z there is no New York date in this arithmetic; it is far outside the calendar.
        if (timestamp < offset) return (0, 0);
        uint256 local = timestamp - offset;
        return (local / DAY, (local % DAY) / 60);
    }

    /// Whether US Eastern daylight time is in force at `timestamp` (the 2007 rule).
    function _isDaylightTime(uint256 timestamp) private pure returns (bool) {
        (uint256 year,,) = _civil(timestamp / DAY);
        // Second Sunday of March at 07:00 UTC; first Sunday of November at 06:00 UTC.
        uint256 start = _nthSunday(year, 3, 8) * DAY + 7 * HOUR;
        uint256 end = _nthSunday(year, 11, 1) * DAY + 6 * HOUR;
        return timestamp >= start && timestamp < end;
    }

    /// The first Sunday on or after `firstDay` of `month` in `year`, as days since 1970-01-01.
    function _nthSunday(uint256 year, uint256 month, uint256 firstDay) private pure returns (uint256) {
        uint256 day = _days(year, month, firstDay);
        uint256 weekday = (day + 4) % 7;
        return day + (7 - weekday) % 7;
    }

    /// The UTC instant of a New York wall-clock minute on a New York day. 04:00 and 20:00 are never
    /// inside a daylight-saving change (02:00 local), so the offset at the EDT candidate decides.
    function _instant(uint256 day, uint256 minuteOfDay) private pure returns (uint256) {
        uint256 edt = day * DAY + minuteOfDay * 60 + 4 * HOUR;
        return _isDaylightTime(edt) ? edt : edt + HOUR;
    }

    /// The next session open after a closed moment on `day` at `minute`, within 14 days and the calendar; else 0.
    function _nextOpen(uint256 day, uint256 minute) private pure returns (uint256) {
        for (uint256 ahead = 0; ahead < 14; ++ahead) {
            uint256 candidate = day + ahead;
            if (candidate > LAST_CALENDAR_DAY) return 0;
            uint256 weekday = (candidate + 4) % 7;
            if (weekday == 0 || weekday == 6 || _isHoliday(candidate)) continue;
            // Today's open counts only while it is still ahead.
            if (ahead == 0 && minute >= OPEN_MINUTE) continue;
            return _instant(candidate, OPEN_MINUTE);
        }
        return 0;
    }

    /// NYSE full-day holidays 2026-2027, as New York days since 1970-01-01.
    function _isHoliday(uint256 day) private pure returns (bool) {
        if (day < FIRST_CALENDAR_DAY || day > LAST_CALENDAR_DAY) return false;
        if (day < 20_819) {
            // 2026: New Year's Day, MLK Day, Washington's Birthday, Good Friday, Memorial Day,
            // Juneteenth, Independence Day (observed 3 Jul), Labor Day, Thanksgiving, Christmas.
            return day == 20_454 || day == 20_472 || day == 20_500 || day == 20_546 || day == 20_598
                || day == 20_623 || day == 20_637 || day == 20_703 || day == 20_783 || day == 20_812;
        }
        // 2027: New Year's Day, MLK Day, Washington's Birthday, Good Friday, Memorial Day,
        // Juneteenth (observed 18 Jun), Independence Day (observed 5 Jul), Labor Day, Thanksgiving,
        // Christmas (observed 24 Dec).
        return day == 20_819 || day == 20_836 || day == 20_864 || day == 20_903 || day == 20_969
            || day == 20_987 || day == 21_004 || day == 21_067 || day == 21_147 || day == 21_176;
    }

    /// Days since 1970-01-01 of a proleptic Gregorian date (Hinnant's days_from_civil), year >= 1970.
    function _days(uint256 year, uint256 month, uint256 dayOfMonth) private pure returns (uint256) {
        uint256 y = month <= 2 ? year - 1 : year;
        uint256 era = y / 400;
        uint256 yoe = y - era * 400;
        uint256 mp = month > 2 ? month - 3 : month + 9;
        uint256 doy = (153 * mp + 2) / 5 + dayOfMonth - 1;
        uint256 doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        return era * 146_097 + doe - 719_468;
    }

    /// The proleptic Gregorian date of a day since 1970-01-01 (Hinnant's civil_from_days).
    function _civil(uint256 day) private pure returns (uint256 year, uint256 month, uint256 dayOfMonth) {
        uint256 z = day + 719_468;
        uint256 era = z / 146_097;
        uint256 doe = z - era * 146_097;
        uint256 yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
        uint256 doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        uint256 mp = (5 * doy + 2) / 153;
        dayOfMonth = doy - (153 * mp + 2) / 5 + 1;
        month = mp < 10 ? mp + 3 : mp - 9;
        year = yoe + era * 400 + (month <= 2 ? 1 : 0);
    }
}

/// Chainlink's AggregatorV3Interface, as the guard passes it through.
interface IAggregatorV3Full {
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);
    function version() external view returns (uint256);
    function getRoundData(uint80 roundId)
        external
        view
        returns (uint80 roundId_, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

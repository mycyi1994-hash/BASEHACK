// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title ReentrantToken
/// @notice For tests only; never deployed. An ERC-20 that, once armed, calls another contract in the
///         middle of its next transferFrom, as a token with transfer hooks would let its holder do.
///         It records whether that call went through, so a test can show what a reentering holder
///         can and cannot do.
contract ReentrantToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    address public target;
    bytes public payload;
    bool public armed;
    bool public lastCallSucceeded;
    bytes public lastCallResult;

    constructor(address holder, uint256 amount) {
        balanceOf[holder] = amount;
    }

    /// @notice Calls `target_` with `payload_` inside the next transferFrom, once.
    function arm(address target_, bytes calldata payload_) external {
        target = target_;
        payload = payload_;
        armed = true;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        return true;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        allowance[from][msg.sender] -= value;
        balanceOf[from] -= value;
        balanceOf[to] += value;
        if (armed) {
            armed = false;
            (lastCallSucceeded, lastCallResult) = target.call(payload);
        }
        return true;
    }
}

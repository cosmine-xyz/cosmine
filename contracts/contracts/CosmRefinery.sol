// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title CosmRefinery
/// @notice Stake ("lock") COSM to earn a share of the HYPE fee the game sends here (1% of all HYPE deployed).
///         Releasing has a cooldown so nobody can stake right before a payout and leave right after.
contract CosmRefinery is ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable cosm;
    uint256 public constant COOLDOWN = 3 days;
    uint256 private constant ACC = 1e18;

    uint256 public totalLocked;
    uint256 public accPerShare; // HYPE per locked COSM, scaled by 1e18
    uint256 public carry;       // HYPE received while nothing was locked
    uint256 public totalDistributed;

    struct Account { uint256 locked; uint256 debt; uint256 owed; uint256 releasing; uint256 unlockAt; }
    mapping(address => Account) public accounts;

    event Locked(address indexed user, uint256 amount);
    event ReleaseRequested(address indexed user, uint256 amount, uint256 unlockAt);
    event Withdrawn(address indexed user, uint256 amount);
    event Claimed(address indexed user, uint256 amount);
    event Reward(uint256 amount);

    constructor(IERC20 _cosm) { cosm = _cosm; }

    receive() external payable { _reward(msg.value); }
    function notifyReward() external payable { _reward(msg.value); }

    function _reward(uint256 amt) internal {
        if (amt == 0) return;
        if (totalLocked == 0) { carry += amt; return; }
        uint256 a = amt + carry; carry = 0;
        accPerShare += (a * ACC) / totalLocked;
        totalDistributed += a;
        emit Reward(a);
    }

    function _sync(Account storage a) internal {
        uint256 accrued = (a.locked * accPerShare) / ACC;
        if (accrued > a.debt) a.owed += accrued - a.debt;
        a.debt = accrued;
    }

    function pendingHype(address user) external view returns (uint256) {
        Account storage a = accounts[user];
        uint256 accrued = (a.locked * accPerShare) / ACC;
        return a.owed + (accrued > a.debt ? accrued - a.debt : 0);
    }

    function lock(uint256 amount) external nonReentrant {
        require(amount > 0, "zero");
        Account storage a = accounts[msg.sender];
        _sync(a);
        cosm.safeTransferFrom(msg.sender, address(this), amount);
        a.locked += amount; totalLocked += amount;
        a.debt = (a.locked * accPerShare) / ACC;
        if (carry > 0 && totalLocked > 0) { uint256 c = carry; carry = 0; accPerShare += (c * ACC) / totalLocked; totalDistributed += c; a.debt = (a.locked * accPerShare) / ACC; }
        emit Locked(msg.sender, amount);
    }

    function requestRelease(uint256 amount) external nonReentrant {
        Account storage a = accounts[msg.sender];
        require(amount > 0 && amount <= a.locked, "amount");
        _sync(a);
        a.locked -= amount; totalLocked -= amount;
        a.debt = (a.locked * accPerShare) / ACC;
        a.releasing += amount;
        a.unlockAt = block.timestamp + COOLDOWN;
        emit ReleaseRequested(msg.sender, amount, a.unlockAt);
    }

    function withdraw() external nonReentrant {
        Account storage a = accounts[msg.sender];
        require(a.releasing > 0, "nothing");
        require(block.timestamp >= a.unlockAt, "cooldown");
        uint256 amt = a.releasing; a.releasing = 0;
        cosm.safeTransfer(msg.sender, amt);
        emit Withdrawn(msg.sender, amt);
    }

    function claim() external nonReentrant {
        Account storage a = accounts[msg.sender];
        _sync(a);
        uint256 amt = a.owed; a.owed = 0;
        require(amt > 0, "nothing");
        (bool ok, ) = msg.sender.call{value: amt}("");
        require(ok, "send");
        emit Claimed(msg.sender, amt);
    }
}

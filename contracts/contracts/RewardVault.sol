// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title RewardVault
/// @notice Holds the COSM that is paid out as mining rewards. COSM has a fixed supply (Montra launch, no mint),
///         so rewards come from this stock, refilled by buybacks. There is deliberately NO withdraw function:
///         COSM can only leave as per-Orbit emission to the game contract.
contract RewardVault is Ownable2Step {
    using SafeERC20 for IERC20;

    IERC20 public immutable cosm;
    address public game;
    /// @notice Emission per Orbit as a fraction of the vault balance, scaled by 1e8 (500 = 0.0005%).
    uint256 public rate = 500;
    uint256 public constant MAX_RATE = 2000; // 0.002% per Orbit hard cap
    uint256 public totalEmitted;

    event GameSet(address game);
    event RateSet(uint256 rate);
    event Emitted(uint256 indexed orbit, uint256 amount, uint256 balanceAfter);

    constructor(IERC20 _cosm, address _owner) Ownable(_owner) {
        cosm = _cosm;
    }

    /// @notice One-time link to the game contract.
    function setGame(address _game) external onlyOwner {
        require(game == address(0), "game set");
        require(_game != address(0), "zero");
        game = _game;
        emit GameSet(_game);
    }

    function setRate(uint256 _rate) external onlyOwner {
        require(_rate <= MAX_RATE, "rate cap");
        rate = _rate;
        emit RateSet(_rate);
    }

    function emissionPreview() public view returns (uint256) {
        return (cosm.balanceOf(address(this)) * rate) / 1e8;
    }

    function emitFor(uint256 orbit) external returns (uint256 amount) {
        require(msg.sender == game, "only game");
        amount = emissionPreview();
        if (amount > 0) {
            totalEmitted += amount;
            cosm.safeTransfer(game, amount);
        }
        emit Emitted(orbit, amount, cosm.balanceOf(address(this)));
    }
}

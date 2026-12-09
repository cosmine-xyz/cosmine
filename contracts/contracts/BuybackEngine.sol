// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title BuybackEngine
/// @notice Collects HYPE (1% of game deposits + Montra creator fees) and spends it buying COSM, which is sent to the
///         RewardVault. Deploy this BEFORE launching COSM on Montra and set it as the creator-fee recipient.
///         Swaps go through a whitelisted router with keeper-built calldata; the contract enforces the minimum COSM
///         received, so a bad route can only fail, never lose more than the slippage the keeper allowed.
contract BuybackEngine is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public cosm;
    address public vault;
    address public keeper;
    uint256 public maxHypePerBuy = 50 ether;
    mapping(address => bool) public routers;    // e.g. Uniswap v4 Universal Router on Elysium
    mapping(address => bool) public feeSources; // e.g. Montra hook / fee splitter, for claiming creator fees
    uint256 public totalHypeSpent;
    uint256 public totalCosmBought;

    event TokenSet(address cosm, address vault);
    event KeeperSet(address keeper);
    event RouterSet(address router, bool allowed);
    event FeeSourceSet(address source, bool allowed);
    event MaxSet(uint256 maxHypePerBuy);
    event Buyback(address indexed router, uint256 hypeIn, uint256 cosmOut);
    event FeesClaimed(address indexed source, uint256 hypeGained);

    modifier onlyKeeper() { require(msg.sender == keeper || msg.sender == owner(), "keeper"); _; }

    constructor(address _owner, address _keeper) Ownable(_owner) { keeper = _keeper; }
    receive() external payable {}

    /// @notice One-time: set COSM and the vault once COSM has been launched.
    function setToken(IERC20 _cosm, address _vault) external onlyOwner {
        require(address(cosm) == address(0), "set");
        require(address(_cosm) != address(0) && _vault != address(0), "zero");
        cosm = _cosm; vault = _vault;
        emit TokenSet(address(_cosm), _vault);
    }
    function setKeeper(address k) external onlyOwner { keeper = k; emit KeeperSet(k); }
    function setRouter(address r, bool ok) external onlyOwner { routers[r] = ok; emit RouterSet(r, ok); }
    function setFeeSource(address s, bool ok) external onlyOwner { feeSources[s] = ok; emit FeeSourceSet(s, ok); }
    function setMaxHypePerBuy(uint256 m) external onlyOwner { maxHypePerBuy = m; emit MaxSet(m); }

    function buy(address router, bytes calldata data, uint256 hypeIn, uint256 minCosmOut) external onlyKeeper nonReentrant returns (uint256 got) {
        require(address(cosm) != address(0), "no token");
        require(routers[router], "router");
        require(hypeIn > 0 && hypeIn <= maxHypePerBuy && hypeIn <= address(this).balance, "amount");
        require(minCosmOut > 0, "minOut");
        uint256 before = cosm.balanceOf(address(this));
        (bool ok, bytes memory ret) = router.call{value: hypeIn}(data);
        if (!ok) { assembly { revert(add(ret, 32), mload(ret)) } }
        got = cosm.balanceOf(address(this)) - before;
        require(got >= minCosmOut, "slippage");
        totalHypeSpent += hypeIn; totalCosmBought += got;
        cosm.safeTransfer(vault, got);
        emit Buyback(router, hypeIn, got);
    }

    /// @notice Pull creator fees from a whitelisted source (e.g. Montra's hook) with a call built by the keeper.
    function claimFees(address source, bytes calldata data) external onlyKeeper nonReentrant {
        require(feeSources[source], "source");
        uint256 before = address(this).balance;
        (bool ok, bytes memory ret) = source.call(data);
        if (!ok) { assembly { revert(add(ret, 32), mload(ret)) } }
        emit FeesClaimed(source, address(this).balance - before);
    }

    /// @notice Sweep any COSM sitting here into the vault (e.g. tokens sent by mistake).
    function sweepCosm() external { uint256 b = cosm.balanceOf(address(this)); if (b > 0) cosm.safeTransfer(vault, b); }

    /// @notice Recover unrelated ERC20 tokens. HYPE and COSM cannot be taken out this way.
    function rescue(IERC20 token, address to, uint256 amount) external onlyOwner {
        require(address(token) != address(cosm), "cosm");
        token.safeTransfer(to, amount);
    }
}

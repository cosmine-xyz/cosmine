// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// Stand-in for the Montra-launched COSM (fixed supply, no owner) in tests and on testnet.
contract MockCOSM is ERC20 {
    constructor(address to) ERC20("Cosmine", "COSM") { _mint(to, 1_000_000_000 ether); }
}

/// Fake router: swaps HYPE for COSM at a fixed rate from its own stock.
contract MockRouter {
    ERC20 public immutable cosm; uint256 public rate; // COSM per HYPE (1e18 scale)
    constructor(ERC20 _cosm, uint256 _rate) { cosm = _cosm; rate = _rate; }
    function swap(address to) external payable { cosm.transfer(to, (msg.value * rate) / 1e18); }
}

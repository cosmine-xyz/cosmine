// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IArbSys} from "./interfaces/ICosmine.sol";

/// @title RandomBeacon
/// @notice Per-Orbit randomness from an operator hash chain mixed with a block hash taken AFTER the Orbit closed.
///  - The operator commits the tip of a hash chain up front (anchor). Each Orbit reveals the next preimage, so the
///    operator cannot choose values after the fact.
///  - The preimage is mixed with the hash of the block in which the Orbit was closed, which nobody knows while the
///    Orbit is still taking deposits. So the operator cannot grind deposits against a known outcome either.
///  - If the operator fails to reveal in time the game voids the Orbit (full refund) and the operator's bond is slashed.
contract RandomBeacon is Ownable2Step {
    address public game;
    address public operator;
    bool public immutable useArbSys; // true on Arbitrum Orbit chains such as Elysium
    IArbSys private constant ARBSYS = IArbSys(address(100));

    bytes32 public lastValue;   // last revealed preimage (or the anchor)
    uint256 public lastIndex;   // Orbit index of lastValue (anchor index = startOrbit - 1)
    uint256 public bond;
    uint256 public constant SLASH = 10 ether; // 10 HYPE per voided Orbit
    uint256 public constant MAX_STEPS = 50_000;
    uint256 public constant REVEAL_BLOCKS = 240; // block hashes are only readable for 256 blocks

    struct Close { uint64 blockNo; bool revealed; bytes32 r; }
    mapping(uint256 => Close) public closes;

    event GameSet(address game);
    event OperatorSet(address operator, bytes32 anchor, uint256 anchorIndex);
    event Closed(uint256 indexed orbit, uint256 blockNo);
    event Revealed(uint256 indexed orbit, bytes32 value, bytes32 r);
    event Slashed(uint256 indexed orbit, uint256 amount);
    event Bonded(uint256 amount, uint256 total);

    constructor(address _owner, bool _useArbSys) Ownable(_owner) { useArbSys = _useArbSys; }

    function setGame(address _game) external onlyOwner { require(game == address(0) && _game != address(0), "game"); game = _game; emit GameSet(_game); }

    /// @notice Set (or rotate) the operator with a fresh hash-chain anchor. anchorIndex must be below any Orbit that
    ///         still needs randomness, i.e. normally currentOrbit - 1 at the time of the call.
    function setOperator(address _operator, bytes32 anchor, uint256 anchorIndex) external onlyOwner {
        operator = _operator; lastValue = anchor; lastIndex = anchorIndex;
        emit OperatorSet(_operator, anchor, anchorIndex);
    }

    function addBond() external payable { bond += msg.value; emit Bonded(msg.value, bond); }

    /// @notice Owner may return the bond to the operator, e.g. after rotating operators.
    function releaseBond(address to, uint256 amount) external onlyOwner {
        require(amount <= bond, "bond"); bond -= amount;
        (bool ok, ) = to.call{value: amount}(""); require(ok, "send");
    }

    function _blockNo() internal view returns (uint256) { return useArbSys ? ARBSYS.arbBlockNumber() : block.number; }
    function _blockHash(uint256 n) internal view returns (bytes32) { return useArbSys ? ARBSYS.arbBlockHash(n) : blockhash(n); }

    function requestClose(uint256 orbit) external {
        require(msg.sender == game, "only game");
        closes[orbit].blockNo = uint64(_blockNo());
        emit Closed(orbit, closes[orbit].blockNo);
    }

    function reveal(uint256 orbit, bytes32 value) external {
        require(msg.sender == operator, "only operator");
        Close storage c = closes[orbit];
        require(c.blockNo != 0 && !c.revealed, "state");
        uint256 nowNo = _blockNo();
        require(nowNo > c.blockNo, "same block");
        require(nowNo - c.blockNo <= REVEAL_BLOCKS, "expired");
        require(orbit > lastIndex && orbit - lastIndex <= MAX_STEPS, "index");
        // the preimage for Orbit j satisfies keccak^(j - lastIndex)(value) == lastValue
        bytes32 h = value;
        uint256 steps = orbit - lastIndex;
        for (uint256 i = 0; i < steps; i++) h = keccak256(abi.encodePacked(h));
        require(h == lastValue, "bad preimage");
        bytes32 bh = _blockHash(c.blockNo);
        require(bh != bytes32(0), "no blockhash");
        c.revealed = true;
        c.r = keccak256(abi.encodePacked(value, bh, orbit));
        lastValue = value; lastIndex = orbit;
        emit Revealed(orbit, value, c.r);
    }

    function randomFor(uint256 orbit) external view returns (bool ready, bytes32 r) { Close storage c = closes[orbit]; return (c.revealed, c.r); }

    function expired(uint256 orbit) external view returns (bool) {
        Close storage c = closes[orbit];
        return c.blockNo != 0 && !c.revealed && _blockNo() - c.blockNo > REVEAL_BLOCKS;
    }

    function slash(uint256 orbit) external returns (uint256 amount) {
        require(msg.sender == game, "only game");
        amount = bond < SLASH ? bond : SLASH;
        if (amount > 0) { bond -= amount; (bool ok, ) = game.call{value: amount}(""); require(ok, "send"); }
        emit Slashed(orbit, amount);
    }
}

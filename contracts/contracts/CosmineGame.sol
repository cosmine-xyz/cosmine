// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IRandomBeacon, IRewardVault, IRefinery} from "./interfaces/ICosmine.sol";

/// @title CosmineGame
/// @notice Asteroid mining on a persistent 32x32 Sector map. Players deploy HYPE on hidden asteroids each Orbit.
///         When an Orbit settles, each touched asteroid's grade is rolled (biased by its revealed neighbours),
///         crowded asteroids may collapse, and the Orbit pot (97% of valid deposits) is split by HYPE x grade
///         multiplier. Miners also share the Orbit's COSM emission from the RewardVault.
/// @dev Admin can only tune parameters inside hard caps and pause NEW drills/scans. Claims and refunds can never
///      be paused, and there is no function that moves player funds anywhere but back to players.
contract CosmineGame is Ownable2Step, ReentrancyGuard, Pausable {
    using SafeERC20 for IERC20;

    // ---------------------------------------------------------------- constants
    uint256 public constant G = 32;
    uint256 public constant TILES = G * G;
    uint256 public constant MAX_PICKS = 16;          // per player per Orbit
    uint256 public constant MAX_TILES_CAP = 256;     // hard cap on asteroids per Orbit (bounds settlement gas)
    uint256 public constant MAX_FEE_BPS = 500;       // 5% hard cap on total fees
    uint256 public constant REVEAL_TIMEOUT = 10 minutes;
    uint256 public constant SECTOR_MAX_AGE = 7 days;
    uint256 public constant SECTOR_DONE_BPS = 9000;  // 90% revealed ends a Sector
    uint256 public constant NEBULA_ODDS = 500;       // 1 in 500 Orbits
    uint256 public constant STRIKE_BPS = 2000;       // Stellarite Strike takes 20% of the HYPE Nebula Pot
    uint256 public constant MINERS_EMISSION_BPS = 9000;
    address public constant BURN = 0x000000000000000000000000000000000000dEaD;

    // ---------------------------------------------------------------- wiring
    IERC20 public immutable cosm;
    IRewardVault public immutable vault;
    IRandomBeacon public immutable beacon;
    IRefinery public immutable refinery;
    address public buyback;
    address public treasury;
    uint256 public immutable genesis;
    uint256 public immutable orbitLength;

    // ---------------------------------------------------------------- parameters
    uint256 public minDeposit = 0.001 ether;
    uint256 public feeBuybackBps = 100;
    uint256 public feeRefineryBps = 100;
    uint256 public feeTreasuryBps = 50;
    uint256 public feeNebulaBps = 50;
    uint256 public scanPrice = 500 ether;            // in COSM (18 decimals)
    uint256 public maxOrbitDeposit;                  // 0 = no cap (use a cap for the launch weeks)
    uint256 public maxTilesPerOrbit = 128;           // ~6M gas to settle at the limit

    // ---------------------------------------------------------------- state
    struct Tile { uint8 state; uint8 grade; uint64 exclusiveUntil; address scanner; } // state: 0 hidden 1 scanned 2 mined 3 collapsed
    struct TileOrbit { uint128 total; uint32 miners; bool voidTile; uint128 strike; }
    struct Orbit {
        uint32 sector; bool closed; bool settled; bool voided; bool nebByAmount;
        uint64 closedAt;
        uint128 total; uint128 potNet; uint128 weight; uint128 cosmMiners;
        uint128 nebH; uint128 nebC; uint128 nebBase;
    }
    struct Pos { uint16 tile; uint128 amount; }
    struct ScanReq { uint16 tile; address who; uint128 paid; }

    uint32 public sectorId = 1;
    uint64 public sectorStartOrbit;      // first Orbit that uses sectorId
    uint64 public sectorStartTime;
    mapping(uint256 => uint256) public sectorRevealed;
    mapping(uint256 => mapping(uint256 => Tile)) internal tiles;          // sector => tile => Tile

    mapping(uint256 => Orbit) public orbits;
    mapping(uint256 => uint16[]) internal touched;
    mapping(uint256 => mapping(uint256 => TileOrbit)) public tileOrbit;    // orbit => tile
    mapping(uint256 => mapping(uint256 => mapping(address => bool))) internal joined;
    mapping(uint256 => mapping(address => Pos[])) internal positions;
    mapping(uint256 => ScanReq[]) internal scans;
    mapping(uint256 => mapping(uint256 => bool)) internal scanRequested;
    mapping(uint256 => mapping(address => bool)) internal scannedBy;
    mapping(address => uint256[]) internal userOrbits;
    mapping(address => uint256) public claimCursor;
    mapping(address => uint256) public cosmRefund;  // escrowed Scan COSM returned (void / tile already gone)

    uint256 public nextSettle;           // Orbits settle strictly in order
    uint256 public nebulaHype;
    uint256 public nebulaCosm;
    uint256 public accruedBuyback;
    uint256 public accruedTreasury;
    uint256 public cosmLiability;        // COSM owed to miners (emitted but unclaimed) + scan escrow

    // ---------------------------------------------------------------- events
    event Drilled(uint256 indexed orbit, address indexed miner, uint16[] tiles, uint256 amountEach);
    event ScanRequested(uint256 indexed orbit, address indexed miner, uint16 tile);
    event OrbitClosed(uint256 indexed orbit);
    event TileResolved(uint256 indexed orbit, uint256 indexed sector, uint16 tile, uint8 grade, bool collapsed);
    event Scanned(uint256 indexed orbit, uint256 indexed sector, uint16 tile, uint8 grade, address scanner);
    event OrbitSettled(uint256 indexed orbit, uint256 total, uint256 potNet, uint256 weight, uint256 cosmMiners);
    event StellariteStrike(uint256 indexed orbit, uint16 tile, uint256 amount);
    event NebulaPaid(uint256 indexed orbit, uint256 hype, uint256 cosm);
    event OrbitVoided(uint256 indexed orbit);
    event SectorStarted(uint256 indexed sector, uint256 fromOrbit);
    event Claimed(address indexed miner, uint256 hype, uint256 cosm, uint256 orbits);
    event ParamsSet();

    constructor(
        IERC20 _cosm, IRewardVault _vault, IRandomBeacon _beacon, IRefinery _refinery,
        address _buyback, address _treasury, address _owner, uint256 _orbitLength, uint256 _genesis
    ) Ownable(_owner) {
        require(_orbitLength >= 10, "orbit");
        cosm = _cosm; vault = _vault; beacon = _beacon; refinery = _refinery;
        buyback = _buyback; treasury = _treasury;
        orbitLength = _orbitLength;
        genesis = _genesis == 0 ? block.timestamp : _genesis;
        sectorStartTime = uint64(block.timestamp);
        uint256 first = currentOrbit() == 0 ? 1 : currentOrbit();
        nextSettle = first;
        sectorStartOrbit = uint64(first);
    }

    receive() external payable { nebulaHype += msg.value; } // slashed bonds and donations feed the Nebula Pot

    // ================================================================ views
    /// @notice Orbits are numbered from 1; Orbit n runs from genesis + (n-1)*orbitLength to genesis + n*orbitLength.
    function currentOrbit() public view returns (uint256) { return block.timestamp < genesis ? 0 : (block.timestamp - genesis) / orbitLength + 1; }
    function orbitEnd(uint256 orbit) public view returns (uint256) { return genesis + orbit * orbitLength; }
    function sectorFor(uint256 orbit) public view returns (uint32) { return orbit >= sectorStartOrbit ? sectorId : sectorId - 1; }
    function feeBps() public view returns (uint256) { return feeBuybackBps + feeRefineryBps + feeTreasuryBps + feeNebulaBps; }
    function multiplier(uint8 g) public pure returns (uint256) { return g == 0 ? 0 : g == 1 ? 25 : g == 2 ? 100 : g == 3 ? 200 : g == 4 ? 500 : 1500; }

    function tileInfo(uint256 sector, uint256 tile) external view returns (Tile memory) { return tiles[sector][tile]; }

    /// @notice Whole Sector as 1024 bytes: high nibble = state, low nibble = grade.
    function sectorMap(uint256 sector) external view returns (bytes memory out) {
        out = new bytes(TILES);
        for (uint256 i = 0; i < TILES; i++) { Tile storage t = tiles[sector][i]; out[i] = bytes1(uint8(t.state << 4 | t.grade)); }
    }

    function orbitTiles(uint256 orbit) external view returns (uint16[] memory ids, uint128[] memory totals, uint32[] memory miners) {
        uint16[] storage list = touched[orbit];
        ids = new uint16[](list.length); totals = new uint128[](list.length); miners = new uint32[](list.length);
        for (uint256 k = 0; k < list.length; k++) { TileOrbit storage to = tileOrbit[orbit][list[k]]; ids[k] = list[k]; totals[k] = to.total; miners[k] = to.miners; }
    }

    function positionsOf(uint256 orbit, address user) external view returns (Pos[] memory) { return positions[orbit][user]; }
    function scansOf(uint256 orbit) external view returns (ScanReq[] memory) { return scans[orbit]; }
    function userOrbitCount(address user) external view returns (uint256) { return userOrbits[user].length; }

    /// @notice Rewards claimable now over at most `maxOrbits` of the user's unclaimed Orbits.
    function pendingRewards(address user, uint256 maxOrbits) external view returns (uint256 hype, uint256 cosmAmt, uint256 processed) {
        (hype, cosmAmt, processed) = _accrue(user, maxOrbits);
        cosmAmt += cosmRefund[user];
    }

    // ================================================================ playing
    function drill(uint16[] calldata picks, uint256 amountEach) external payable whenNotPaused nonReentrant {
        require(currentOrbit() > 0, "not started");
        uint256 n = picks.length;
        require(n > 0, "no picks");
        require(amountEach >= minDeposit, "min deposit");
        require(msg.value == amountEach * n, "value");
        uint256 o = currentOrbit();
        Orbit storage ob = orbits[o];
        uint32 sector = sectorFor(o);
        if (ob.total == 0 && scans[o].length == 0) ob.sector = sector; else require(ob.sector == sector, "sector");
        Pos[] storage mine = positions[o][msg.sender];
        require(mine.length + n <= MAX_PICKS, "max picks");
        if (mine.length == 0 && !scannedBy[o][msg.sender]) userOrbits[msg.sender].push(o);
        for (uint256 k = 0; k < n; k++) {
            uint16 t = picks[k];
            require(t < TILES, "tile");
            Tile storage tl = tiles[sector][t];
            require(tl.state == 0 || (tl.state == 1 && (o > tl.exclusiveUntil || tl.scanner == msg.sender)), "unavailable");
            require(!joined[o][t][msg.sender], "duplicate");
            joined[o][t][msg.sender] = true;
            TileOrbit storage to = tileOrbit[o][t];
            if (to.total == 0) { require(touched[o].length < maxTilesPerOrbit, "orbit full"); touched[o].push(t); }
            to.total += uint128(amountEach);
            to.miners += 1;
            mine.push(Pos(t, uint128(amountEach)));
        }
        ob.total += uint128(msg.value);
        require(maxOrbitDeposit == 0 || ob.total <= maxOrbitDeposit, "orbit cap");
        emit Drilled(o, msg.sender, picks, amountEach);
    }

    /// @notice Pay COSM to reveal one hidden asteroid at the end of this Orbit and get 2 Orbits of exclusive drilling.
    ///         The COSM is escrowed and burned at settlement (refunded if the Orbit is voided or the tile is gone).
    function scan(uint16 tile) external whenNotPaused nonReentrant {
        require(tile < TILES, "tile");
        require(currentOrbit() > 0, "not started");
        uint256 o = currentOrbit();
        Orbit storage ob = orbits[o];
        uint32 sector = sectorFor(o);
        if (ob.total == 0 && scans[o].length == 0) ob.sector = sector; else require(ob.sector == sector, "sector");
        require(tiles[sector][tile].state == 0, "not hidden");
        require(!scanRequested[o][tile], "already scanning");
        require(!scannedBy[o][msg.sender], "one scan per orbit");
        require(scans[o].length < maxTilesPerOrbit, "orbit full");
        scanRequested[o][tile] = true;
        if (!scannedBy[o][msg.sender] && positions[o][msg.sender].length == 0) userOrbits[msg.sender].push(o);
        scannedBy[o][msg.sender] = true;
        uint256 price = scanPrice;
        cosm.safeTransferFrom(msg.sender, address(this), price);
        cosmLiability += price;
        scans[o].push(ScanReq(tile, msg.sender, uint128(price)));
        emit ScanRequested(o, msg.sender, tile);
    }

    // ================================================================ settlement (permissionless)
    /// @notice Settle empty Orbits in bulk so the queue never stalls.
    function skipEmpty(uint256 maxCount) public {
        uint256 cur = currentOrbit();
        for (uint256 i = 0; i < maxCount && nextSettle < cur; i++) {
            Orbit storage ob = orbits[nextSettle];
            if (ob.total != 0 || scans[nextSettle].length != 0) break;
            ob.settled = true;
            nextSettle++;
        }
    }

    /// @notice Close the next Orbit in the queue and ask the beacon for randomness.
    function close() external {
        skipEmpty(500);
        uint256 o = nextSettle;
        require(o < currentOrbit(), "not ended");
        Orbit storage ob = orbits[o];
        require(!ob.closed, "closed");
        ob.closed = true;
        ob.closedAt = uint64(block.timestamp);
        beacon.requestClose(o);
        emit OrbitClosed(o);
    }

    function settle() external nonReentrant {
        uint256 o = nextSettle;
        Orbit storage ob = orbits[o];
        require(ob.closed && !ob.settled && !ob.voided, "state");
        (bool ready, bytes32 r) = beacon.randomFor(o);
        require(ready, "no randomness");
        _settle(o, ob, r);
        nextSettle = o + 1;
        _maybeNewSector();
    }

    /// @notice If the operator does not reveal in time, anyone can void the Orbit: every deposit is refunded in full.
    function voidOrbit() external nonReentrant {
        uint256 o = nextSettle;
        Orbit storage ob = orbits[o];
        require(ob.closed && !ob.settled && !ob.voided, "state");
        (bool ready, ) = beacon.randomFor(o);
        require(!ready, "revealed");
        require(block.timestamp > ob.closedAt + REVEAL_TIMEOUT || beacon.expired(o), "wait");
        ob.voided = true;
        ScanReq[] storage sr = scans[o];
        for (uint256 k = 0; k < sr.length; k++) cosmRefund[sr[k].who] += sr[k].paid;
        nextSettle = o + 1;
        beacon.slash(o);
        emit OrbitVoided(o);
    }

    function _settle(uint256 o, Orbit storage ob, bytes32 r) internal {
        uint256 sector = ob.sector;
        (uint256 valid, uint256 collapsedTotal, uint256 weight) = _resolveTiles(o, sector, r);
        uint256 pot = _takeFees(valid, collapsedTotal, weight);
        _strikes(o, sector);
        uint256 cosmMiners = _emission(o, valid, weight);
        _nebula(o, ob, r, valid, weight);
        _settleScans(o, sector, r);
        ob.potNet = uint128(pot); ob.weight = uint128(weight); ob.cosmMiners = uint128(cosmMiners);
        ob.settled = true;
        emit OrbitSettled(o, ob.total, pot, weight, cosmMiners);
    }

    function _resolveTiles(uint256 o, uint256 sector, bytes32 r) internal returns (uint256 valid, uint256 collapsedTotal, uint256 weight) {
        uint16[] storage list = touched[o];
        for (uint256 k = 0; k < list.length; k++) {
            (uint256 v, uint256 c, uint256 w) = _resolveTile(o, sector, list[k], r);
            valid += v; collapsedTotal += c; weight += w;
        }
    }

    function _resolveTile(uint256 o, uint256 sector, uint16 t, bytes32 r) internal returns (uint256 valid, uint256 collapsedAmt, uint256 weight) {
        Tile storage tl = tiles[sector][t];
        TileOrbit storage to = tileOrbit[o][t];
        if (tl.state >= 2) { to.voidTile = true; return (0, 0, 0); } // mined by an earlier Orbit: refunded on claim
        valid = to.total;
        uint8 g = tl.state == 1 ? tl.grade : _rollGrade(sector, t, r, "g");
        uint256 chance = to.miners > 1 ? (uint256(to.miners) - 1) * 200 : 0;
        if (chance > 2000) chance = 2000;
        bool collapsed = uint256(keccak256(abi.encodePacked(r, t, "c"))) % 10000 < chance;
        if (tl.state == 0) sectorRevealed[sector]++;
        if (collapsed) { tl.state = 3; tl.grade = 0; collapsedAmt = valid; }
        else { tl.state = 2; tl.grade = g; weight = valid * multiplier(g); }
        emit TileResolved(o, sector, t, collapsed ? 0 : g, collapsed);
    }

    function _takeFees(uint256 valid, uint256 collapsedTotal, uint256 weight) internal returns (uint256 pot) {
        uint256 fb = feeBps();
        uint256 fee = (valid * fb) / 10000;
        uint256 toBuyback = (valid * feeBuybackBps) / 10000;
        uint256 toRefinery = (valid * feeRefineryBps) / 10000;
        uint256 toTreasury = (valid * feeTreasuryBps) / 10000;
        accruedBuyback += toBuyback; accruedTreasury += toTreasury;
        nebulaHype += fee - toBuyback - toRefinery - toTreasury;
        if (toRefinery > 0) refinery.notifyReward{value: toRefinery}();
        uint256 collapsedNet = collapsedTotal - (collapsedTotal * fb) / 10000;
        pot = valid - fee - collapsedNet;
        nebulaHype += collapsedNet;
        if (weight == 0) { nebulaHype += pot; pot = 0; }
    }

    /// Stellarite Strikes: 20% of the HYPE Nebula Pot to that asteroid's miners
    function _strikes(uint256 o, uint256 sector) internal {
        uint16[] storage list = touched[o];
        for (uint256 k = 0; k < list.length; k++) {
            uint16 t = list[k];
            Tile storage tl = tiles[sector][t];
            TileOrbit storage to = tileOrbit[o][t];
            if (!to.voidTile && tl.state == 2 && tl.grade == 5 && nebulaHype > 0) {
                uint256 strike = (nebulaHype * STRIKE_BPS) / 10000;
                nebulaHype -= strike; to.strike = uint128(strike);
                emit StellariteStrike(o, t, strike);
            }
        }
    }

    function _emission(uint256 o, uint256 valid, uint256 weight) internal returns (uint256 cosmMiners) {
        uint256 em = valid > 0 ? vault.emitFor(o) : 0;
        cosmMiners = (em * MINERS_EMISSION_BPS) / 10000;
        nebulaCosm += em - cosmMiners;
        if (weight == 0) { nebulaCosm += cosmMiners; cosmMiners = 0; }
        cosmLiability += cosmMiners;
    }

    function _nebula(uint256 o, Orbit storage ob, bytes32 r, uint256 valid, uint256 weight) internal {
        if (valid == 0 || uint256(keccak256(abi.encodePacked(r, "n"))) % NEBULA_ODDS != 0) return;
        ob.nebH = uint128(nebulaHype); ob.nebC = uint128(nebulaCosm);
        ob.nebByAmount = weight == 0;
        ob.nebBase = uint128(weight == 0 ? valid : weight);
        cosmLiability += nebulaCosm;
        nebulaHype = 0; nebulaCosm = 0;
        emit NebulaPaid(o, ob.nebH, ob.nebC);
    }

    function _settleScans(uint256 o, uint256 sector, bytes32 r) internal {
        ScanReq[] storage sr = scans[o];
        for (uint256 k = 0; k < sr.length; k++) {
            Tile storage tl = tiles[sector][sr[k].tile];
            if (tl.state == 0) {
                uint8 g = _rollGrade(sector, sr[k].tile, r, "s");
                tl.state = 1; tl.grade = g; tl.exclusiveUntil = uint64(o + 2); tl.scanner = sr[k].who;
                sectorRevealed[sector]++;
                cosmLiability -= sr[k].paid;
                cosm.safeTransfer(BURN, sr[k].paid);
                emit Scanned(o, sector, sr[k].tile, g, sr[k].who);
            } else {
                cosmRefund[sr[k].who] += sr[k].paid; // tile got mined this Orbit: escrow stays owed, as a refund
            }
        }
    }

    /// @dev Grade roll: base table, then +1 with chance 15% x neighbour average (cap 75%),
    ///      then -1 with 50% if at least 3 neighbours are revealed and all are Void.
    function _rollGrade(uint256 sector, uint16 t, bytes32 r, bytes1 salt) internal view returns (uint8 g) {
        uint256 u = uint256(keccak256(abi.encodePacked(r, t, salt, "b"))) % 1_000_000;
        g = u < 350_000 ? 0 : u < 650_000 ? 1 : u < 850_000 ? 2 : u < 950_000 ? 3 : u < 990_000 ? 4 : 5;
        (uint256 n, uint256 sum) = _neighbours(sector, t);
        if (n > 0) {
            uint256 pUp = (1500 * sum) / n; if (pUp > 7500) pUp = 7500;
            if (uint256(keccak256(abi.encodePacked(r, t, salt, "u"))) % 10000 < pUp && g < 5) g++;
            if (n >= 3 && sum == 0 && uint256(keccak256(abi.encodePacked(r, t, salt, "d"))) % 10000 < 5000 && g > 0) g--;
        }
    }

    function _neighbours(uint256 sector, uint16 t) internal view returns (uint256 n, uint256 sum) {
        int256 x = int256(uint256(t % G)); int256 y = int256(uint256(t / G));
        for (int256 dy = -1; dy <= 1; dy++) for (int256 dx = -1; dx <= 1; dx++) {
            if (dx == 0 && dy == 0) continue;
            int256 X = x + dx; int256 Y = y + dy;
            if (X < 0 || Y < 0 || X >= int256(G) || Y >= int256(G)) continue;
            Tile storage nb = tiles[sector][uint256(Y) * G + uint256(X)];
            if (nb.state != 0) { n++; if (nb.state != 3) sum += nb.grade; }
        }
    }

    function _maybeNewSector() internal {
        if (nextSettle < sectorStartOrbit) return; // a new Sector is already scheduled
        if (sectorRevealed[sectorId] * 10000 >= TILES * SECTOR_DONE_BPS || block.timestamp >= sectorStartTime + SECTOR_MAX_AGE) {
            sectorId++;
            sectorStartOrbit = uint64(currentOrbit() + 1);
            sectorStartTime = uint64(block.timestamp);
            emit SectorStarted(sectorId, sectorStartOrbit);
        }
    }

    // ================================================================ claims (never pausable)
    function _accrue(address user, uint256 maxOrbits) internal view returns (uint256 hype, uint256 cosmAmt, uint256 processed) {
        uint256[] storage list = userOrbits[user];
        uint256 i = claimCursor[user];
        for (; i < list.length && processed < maxOrbits; i++) {
            uint256 o = list[i];
            Orbit storage ob = orbits[o];
            if (!ob.settled && !ob.voided) break;
            processed++;
            Pos[] storage ps = positions[o][user];
            for (uint256 k = 0; k < ps.length; k++) {
                uint256 amt = ps[k].amount;
                if (ob.voided) { hype += amt; continue; }
                TileOrbit storage to = tileOrbit[o][ps[k].tile];
                if (to.voidTile) { hype += amt; continue; }
                Tile storage tl = tiles[ob.sector][ps[k].tile];
                uint256 w = tl.state == 3 ? 0 : amt * multiplier(tl.grade);
                if (ob.weight > 0 && w > 0) {
                    hype += (uint256(ob.potNet) * w) / ob.weight;
                    cosmAmt += (uint256(ob.cosmMiners) * w) / ob.weight;
                }
                if (to.strike > 0) hype += (uint256(to.strike) * amt) / to.total;
                if (ob.nebBase > 0) {
                    uint256 base = ob.nebByAmount ? amt : w;
                    hype += (uint256(ob.nebH) * base) / ob.nebBase;
                    cosmAmt += (uint256(ob.nebC) * base) / ob.nebBase;
                }
            }
        }
    }

    function claim(uint256 maxOrbits) external nonReentrant {
        (uint256 hype, uint256 cosmAmt, uint256 processed) = _accrue(msg.sender, maxOrbits);
        claimCursor[msg.sender] += processed;
        uint256 refund = cosmRefund[msg.sender];
        if (refund > 0) { cosmRefund[msg.sender] = 0; cosmAmt += refund; }
        require(hype > 0 || cosmAmt > 0 || processed > 0, "nothing");
        if (cosmAmt > 0) { cosmLiability -= cosmAmt > cosmLiability ? cosmLiability : cosmAmt; cosm.safeTransfer(msg.sender, cosmAmt); }
        if (hype > 0) { (bool ok, ) = msg.sender.call{value: hype}(""); require(ok, "send"); }
        emit Claimed(msg.sender, hype, cosmAmt, processed);
    }

    /// @notice Push accrued fees to the BuybackEngine and the treasury. Anyone can call.
    function flushFees() external nonReentrant {
        uint256 b = accruedBuyback; uint256 t = accruedTreasury;
        accruedBuyback = 0; accruedTreasury = 0;
        if (b > 0) { (bool ok, ) = buyback.call{value: b}(""); if (!ok) accruedBuyback = b; }
        if (t > 0) { (bool ok2, ) = treasury.call{value: t}(""); if (!ok2) accruedTreasury = t; }
    }

    // ================================================================ admin (bounded)
    function setFees(uint256 buybackBps, uint256 refineryBps, uint256 treasuryBps, uint256 nebulaBps) external onlyOwner {
        require(buybackBps + refineryBps + treasuryBps + nebulaBps <= MAX_FEE_BPS, "fee cap");
        feeBuybackBps = buybackBps; feeRefineryBps = refineryBps; feeTreasuryBps = treasuryBps; feeNebulaBps = nebulaBps;
        emit ParamsSet();
    }
    function setScanPrice(uint256 p) external onlyOwner { require(p >= 50 ether && p <= 5000 ether, "range"); scanPrice = p; emit ParamsSet(); }
    function setMinDeposit(uint256 m) external onlyOwner { require(m >= 0.0001 ether && m <= 1 ether, "range"); minDeposit = m; emit ParamsSet(); }
    function setMaxOrbitDeposit(uint256 m) external onlyOwner { maxOrbitDeposit = m; emit ParamsSet(); }
    function setMaxTilesPerOrbit(uint256 m) external onlyOwner { require(m >= 16 && m <= MAX_TILES_CAP, "range"); maxTilesPerOrbit = m; emit ParamsSet(); }
    function setTreasury(address t) external onlyOwner { require(t != address(0), "zero"); treasury = t; emit ParamsSet(); }
    function setBuyback(address b) external onlyOwner { require(b != address(0), "zero"); buyback = b; emit ParamsSet(); }
    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }
}

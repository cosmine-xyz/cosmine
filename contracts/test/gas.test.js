const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const E = (n) => ethers.parseEther(String(n));
describe("Gas", function () {
  it("settles a full Orbit (256 asteroids) and reports gas", async function () {
    this.timeout(300000);
    const signers = await ethers.getSigners();
    const [owner, treasury, keeper] = signers;
    const cosm = await (await ethers.getContractFactory("MockCOSM")).deploy(owner.address);
    const vault = await (await ethers.getContractFactory("RewardVault")).deploy(cosm, owner.address);
    const refinery = await (await ethers.getContractFactory("CosmRefinery")).deploy(cosm);
    const beacon = await (await ethers.getContractFactory("RandomBeacon")).deploy(owner.address, false);
    const buyback = await (await ethers.getContractFactory("BuybackEngine")).deploy(owner.address, keeper.address);
    const game = await (await ethers.getContractFactory("CosmineGame")).deploy(cosm, vault, beacon, refinery, buyback, treasury.address, owner.address, 60, 0);
    await vault.setGame(game); await beacon.setGame(game);
    const seed = ethers.hexlify(ethers.randomBytes(32)); const hashN = (k) => { let h = seed; for (let i = 0; i < k; i++) h = ethers.keccak256(h); return h; };
    const a = Number(await game.currentOrbit()) - 1; await beacon.setOperator(keeper.address, hashN(100), a);
    await cosm.transfer(vault, E(120_000_000)); await game.setMaxTilesPerOrbit(256);
    const players = signers.slice(3, 19);
    let dg = 0n;
    for (const [k, p] of players.entries()) {
      const picks = Array.from({ length: 16 }, (_, i) => k * 64 + i * 2 + (k % 2 ? 32 : 0));
      const rc = await (await game.connect(p).drill(picks, E(0.01), { value: E(0.16) })).wait(); dg = rc.gasUsed > dg ? rc.gasUsed : dg;
    }
    const o = await game.currentOrbit();
    await time.increaseTo(Number(await game.orbitEnd(o)) + 1);
    await game.close(); await ethers.provider.send("evm_mine", []);
    await beacon.connect(keeper).reveal(o, hashN(100 - (Number(o) - a)));
    const rc = await (await game.settle()).wait();
    const cl = await (await game.connect(players[0]).claim(10)).wait();
    console.log("      drill (16 picks) gas:", dg.toString(), "| settle (256 tiles) gas:", rc.gasUsed.toString(), "| claim gas:", cl.gasUsed.toString());
    expect(rc.gasUsed).to.be.lt(30_000_000n);
  });
});

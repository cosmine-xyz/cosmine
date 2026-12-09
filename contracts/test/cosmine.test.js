const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const E = (n) => ethers.parseEther(String(n));
const ORBIT = 60;

// Operator hash chain: anchor = H^N(seed); value for orbit j = H^(N - (j - anchorIndex))(seed)
function makeChain(anchorIndex, N = 400) {
  const seed = ethers.hexlify(ethers.randomBytes(32));
  const hashN = (k) => { let h = seed; for (let i = 0; i < k; i++) h = ethers.keccak256(h); return h; };
  return { anchor: hashN(N), anchorIndex, valueFor: (j) => hashN(N - (j - anchorIndex)) };
}

async function deploy() {
  const [owner, treasury, keeper, alice, bob, carol, ...rest] = await ethers.getSigners();
  const COSM = await ethers.getContractFactory("MockCOSM");
  const cosm = await COSM.deploy(owner.address);
  const vault = await (await ethers.getContractFactory("RewardVault")).deploy(cosm, owner.address);
  const refinery = await (await ethers.getContractFactory("CosmRefinery")).deploy(cosm);
  const beacon = await (await ethers.getContractFactory("RandomBeacon")).deploy(owner.address, false);
  const buyback = await (await ethers.getContractFactory("BuybackEngine")).deploy(owner.address, keeper.address);
  const game = await (await ethers.getContractFactory("CosmineGame")).deploy(
    cosm, vault, beacon, refinery, buyback, treasury.address, owner.address, ORBIT, 0);
  await vault.setGame(game);
  await beacon.setGame(game);
  const cur = await game.currentOrbit();
  const chain = makeChain(Number(cur) - 1);
  await beacon.setOperator(keeper.address, chain.anchor, chain.anchorIndex);
  await beacon.connect(keeper).addBond({ value: E(100) });
  await cosm.transfer(vault, E(120_000_000));
  for (const u of [alice, bob, carol]) await cosm.transfer(u.address, E(100_000));
  return { owner, treasury, keeper, alice, bob, carol, rest, cosm, vault, refinery, beacon, buyback, game, chain };
}

async function nextOrbit(game) {
  const o = await game.currentOrbit();
  await time.increaseTo(Number(await game.orbitEnd(o)) + 1);
}

async function settleNext(ctx) {
  const { game, beacon, keeper, chain } = ctx;
  await game.close();
  const o = await game.nextSettle();
  await ethers.provider.send("evm_mine", []);
  await beacon.connect(keeper).reveal(o, chain.valueFor(Number(o)));
  await game.settle();
  return o;
}

describe("Cosmine", function () {
  it("drills, settles, pays HYPE + COSM by grade weight and routes fees", async function () {
    const ctx = await deploy();
    const { game, alice, bob, refinery, buyback, treasury, vault, cosm } = ctx;
    const o = await game.currentOrbit();
    await game.connect(alice).drill([10, 11, 12], E(0.1), { value: E(0.3) });
    await game.connect(bob).drill([12, 500], E(0.2), { value: E(0.4) });
    const [ids, totals, miners] = await game.orbitTiles(o);
    expect(ids.map(Number)).to.deep.equal([10, 11, 12, 500]);
    expect(miners[2]).to.equal(2n);
    expect(totals[2]).to.equal(E(0.3));

    const vaultBefore = await cosm.balanceOf(vault);
    await nextOrbit(game);
    await settleNext(ctx);
    const ob = await game.orbits(o);
    expect(ob.settled).to.equal(true);

    // every touched tile is now mined (2) or collapsed (3)
    for (const t of [10, 11, 12, 500]) expect(Number((await game.tileInfo(ob.sector, t)).state)).to.be.oneOf([2, 3]);

    // fees: 1% refinery (carried, nothing locked), 1% buyback + 0.5% treasury accrued, 0.5% nebula
    const valid = E(0.7);
    expect(await ethers.provider.getBalance(refinery)).to.equal(valid / 100n);
    expect(await game.accruedBuyback()).to.equal(valid / 100n);
    expect(await game.accruedTreasury()).to.equal(valid / 200n);
    await game.flushFees();
    expect(await ethers.provider.getBalance(buyback)).to.equal(valid / 100n);

    // emission came out of the vault
    expect(await cosm.balanceOf(vault)).to.be.lt(vaultBefore);

    // claims never exceed the pot; contract stays solvent
    const pa = await game.pendingRewards(alice.address, 50);
    const pb = await game.pendingRewards(bob.address, 50);
    expect(pa.hype + pb.hype).to.be.lte(ob.potNet + 1000n + (await game.tileOrbit(o, 12)).strike);
    if (ob.weight > 0n) expect(pa.hype + pb.hype).to.be.gt(0n);
    const bal0 = await cosm.balanceOf(alice.address);
    if (pa.hype > 0n || pa.cosmAmt > 0n) {
      await game.connect(alice).claim(50);
      expect(await cosm.balanceOf(alice.address)).to.equal(bal0 + pa.cosmAmt);
    }
  });

  it("enforces deposit rules", async function () {
    const { game, alice } = await deploy();
    await expect(game.connect(alice).drill([1], E(0.0005), { value: E(0.0005) })).to.be.revertedWith("min deposit");
    await expect(game.connect(alice).drill([1, 2], E(0.1), { value: E(0.1) })).to.be.revertedWith("value");
    await expect(game.connect(alice).drill([1024], E(0.1), { value: E(0.1) })).to.be.revertedWith("tile");
    await game.connect(alice).drill([1], E(0.1), { value: E(0.1) });
    await expect(game.connect(alice).drill([1], E(0.1), { value: E(0.1) })).to.be.revertedWith("duplicate");
    const many = Array.from({ length: 16 }, (_, i) => 100 + i);
    await expect(game.connect(alice).drill(many, E(0.01), { value: E(0.16) })).to.be.revertedWith("max picks");
  });

  it("scan escrows COSM, burns it at settlement, reveals the tile and grants 2 Orbits of exclusivity", async function () {
    const ctx = await deploy();
    const { game, alice, bob, cosm } = ctx;
    await cosm.connect(alice).approve(game, E(500));
    await game.connect(alice).scan(77);
    await expect(game.connect(alice).scan(78)).to.be.revertedWith("one scan per orbit");
    await nextOrbit(game);
    const o = await settleNext(ctx);
    expect(await cosm.balanceOf("0x000000000000000000000000000000000000dEaD")).to.equal(E(500));
    const sector = (await game.orbits(o)).sector;
    const t = await game.tileInfo(sector, 77);
    expect(t.state).to.equal(1n);
    expect(t.scanner).to.equal(alice.address);
    await expect(game.connect(bob).drill([77], E(0.1), { value: E(0.1) })).to.be.revertedWith("unavailable");
    await game.connect(alice).drill([77], E(0.1), { value: E(0.1) });
  });

  it("voids an Orbit when the operator does not reveal: full refunds and the bond is slashed", async function () {
    const ctx = await deploy();
    const { game, alice, cosm, beacon } = ctx;
    await game.connect(alice).drill([5, 6], E(0.5), { value: E(1) });
    await cosm.connect(alice).approve(game, E(500));
    await game.connect(alice).scan(9);
    await nextOrbit(game);
    await game.close();
    await expect(game.voidOrbit()).to.be.revertedWith("wait");
    await time.increase(11 * 60);
    const bond0 = await beacon.bond();
    await game.voidOrbit();
    expect(await beacon.bond()).to.equal(bond0 - E(10));
    expect(await game.nebulaHype()).to.equal(E(10));
    const p = await game.pendingRewards(alice.address, 10);
    expect(p.hype).to.equal(E(1));
    expect(p.cosmAmt).to.equal(E(500));
    const c0 = await cosm.balanceOf(alice.address);
    await game.connect(alice).claim(10);
    expect(await cosm.balanceOf(alice.address)).to.equal(c0 + E(500));
  });

  it("rejects a wrong preimage and skips empty Orbits", async function () {
    const ctx = await deploy();
    const { game, beacon, keeper, alice, chain } = ctx;
    await nextOrbit(game); await nextOrbit(game); await nextOrbit(game); // three empty Orbits
    await game.connect(alice).drill([3], E(0.1), { value: E(0.1) });
    const o = await game.currentOrbit();
    await nextOrbit(game);
    await game.close();
    expect(await game.nextSettle()).to.equal(o);
    await ethers.provider.send("evm_mine", []);
    await expect(beacon.connect(keeper).reveal(o, ethers.ZeroHash)).to.be.revertedWith("bad preimage");
    await beacon.connect(keeper).reveal(o, chain.valueFor(Number(o)));
    await game.settle();
    expect(await game.nextSettle()).to.equal(o + 1n);
  });

  it("refunds deposits on a tile that an earlier Orbit mined before this one settled", async function () {
    const ctx = await deploy();
    const { game, alice, bob } = ctx;
    await game.connect(alice).drill([40], E(0.1), { value: E(0.1) });
    await nextOrbit(game);
    await game.connect(bob).drill([40], E(0.3), { value: E(0.3) }); // tile still hidden: earlier Orbit not settled
    await settleNext(ctx);
    await nextOrbit(game);
    await settleNext(ctx);
    const p = await game.pendingRewards(bob.address, 10);
    expect(p.hype).to.equal(E(0.3));
  });

  it("stays solvent over many Orbits with crowded tiles", async function () {
    this.timeout(200000);
    const ctx = await deploy();
    const { game, rest, alice, bob, carol } = ctx;
    const players = [alice, bob, carol, ...rest.slice(0, 9)];
    for (let r = 0; r < 12; r++) {
      for (const [k, p] of players.entries()) {
        const picks = [ (r * 37 + k) % 1024, (r * 37 + 500) % 1024 ]; // second tile crowded by everyone
        await game.connect(p).drill(picks, E(0.05), { value: E(0.1) });
      }
      await nextOrbit(game);
      await settleNext(ctx);
    }
    let owed = 0n;
    for (const p of players) owed += (await game.pendingRewards(p.address, 100)).hype;
    const bal = await ethers.provider.getBalance(game);
    const reserved = owed + (await game.nebulaHype()) + (await game.accruedBuyback()) + (await game.accruedTreasury());
    expect(bal).to.be.gte(reserved);
    for (const p of players) { const pr = await game.pendingRewards(p.address, 100); if (pr.hype > 0n || pr.cosmAmt > 0n) await game.connect(p).claim(100); }
    expect(await ethers.provider.getBalance(game)).to.be.gte((await game.nebulaHype()) + (await game.accruedBuyback()) + (await game.accruedTreasury()));
  });

  it("refinery shares HYPE by locked COSM with a 3-day release", async function () {
    const { refinery, cosm, alice, bob, owner } = await deploy();
    await cosm.connect(alice).approve(refinery, E(1000));
    await cosm.connect(bob).approve(refinery, E(3000));
    await refinery.connect(alice).lock(E(1000));
    await refinery.connect(bob).lock(E(3000));
    await refinery.connect(owner).notifyReward({ value: E(4) });
    expect(await refinery.pendingHype(alice.address)).to.equal(E(1));
    expect(await refinery.pendingHype(bob.address)).to.equal(E(3));
    await refinery.connect(alice).claim();
    await refinery.connect(alice).requestRelease(E(1000));
    await expect(refinery.connect(alice).withdraw()).to.be.revertedWith("cooldown");
    await time.increase(3 * 86400 + 1);
    await refinery.connect(alice).withdraw();
    expect(await cosm.balanceOf(alice.address)).to.equal(E(100_000));
  });

  it("buyback swaps through a whitelisted router, enforces min out, sends COSM to the vault", async function () {
    const { buyback, cosm, vault, keeper, owner, alice } = await deploy();
    const router = await (await ethers.getContractFactory("MockRouter")).deploy(cosm, E(1000));
    await cosm.transfer(router, E(1_000_000));
    await buyback.setToken(cosm, vault);
    await owner.sendTransaction({ to: buyback, value: E(2) });
    const data = router.interface.encodeFunctionData("swap", [await buyback.getAddress()]);
    await expect(buyback.connect(keeper).buy(router, data, E(1), E(900))).to.be.revertedWith("router");
    await buyback.setRouter(router, true);
    await expect(buyback.connect(keeper).buy(router, data, E(1), E(1001))).to.be.revertedWith("slippage");
    const v0 = await cosm.balanceOf(vault);
    await buyback.connect(keeper).buy(router, data, E(1), E(1000));
    expect(await cosm.balanceOf(vault)).to.equal(v0 + E(1000));
    await expect(buyback.connect(alice).buy(router, data, E(1), E(1))).to.be.revertedWith("keeper");
    await expect(buyback.setToken(cosm, vault)).to.be.revertedWith("set");
  });

  it("admin is bounded: fee cap, vault rate cap, no vault withdraw, pause never blocks claims", async function () {
    const ctx = await deploy();
    const { game, vault, alice } = ctx;
    await expect(game.setFees(200, 200, 100, 100)).to.be.revertedWith("fee cap");
    await expect(vault.setRate(5000)).to.be.revertedWith("rate cap");
    expect(vault.interface.fragments.map((f) => f.name)).to.not.include("withdraw");
    await game.connect(alice).drill([8], E(0.1), { value: E(0.1) });
    await game.pause();
    await expect(game.connect(alice).drill([9], E(0.1), { value: E(0.1) })).to.be.reverted;
    await nextOrbit(game);
    await settleNext(ctx);
    const p = await game.pendingRewards(alice.address, 10);
    if (p.hype > 0n || p.cosmAmt > 0n) await game.connect(alice).claim(10);
  });
});

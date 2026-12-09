// Step 3 — after the keeper created its hash chain (keeper: npm run chain:init → prints the anchor).
// Registers the operator + anchor, posts the bond, routers/fee sources, and hands ownership to OWNER_ADDRESS.
const { load, save, need, ethers } = require("./lib");
async function main() {
  const d = load();
  const anchor = need("BEACON_ANCHOR");
  const keeper = need("KEEPER_ADDRESS");
  const beacon = await ethers.getContractAt("RandomBeacon", d.beacon);
  const game = await ethers.getContractAt("CosmineGame", d.game);
  const cur = Number(await game.currentOrbit());
  const anchorIndex = Number(process.env.BEACON_ANCHOR_INDEX ?? Math.max(0, cur - 1));
  await (await beacon.setOperator(keeper, anchor, anchorIndex)).wait();
  d.anchorIndex = anchorIndex; d.operator = keeper; save(d);
  console.log("operator set, anchor index", anchorIndex);
  if (process.env.BEACON_BOND) await (await beacon.addBond({ value: ethers.parseEther(process.env.BEACON_BOND) })).wait();

  const bb = await ethers.getContractAt("BuybackEngine", d.buyback);
  if (process.env.SWAP_ROUTER) await (await bb.setRouter(process.env.SWAP_ROUTER, true)).wait();
  if (process.env.MONTRA_FEE_SOURCE) await (await bb.setFeeSource(process.env.MONTRA_FEE_SOURCE, true)).wait();

  const newOwner = process.env.OWNER_ADDRESS;
  if (newOwner) {
    for (const [name, addr] of [["CosmineGame", d.game], ["RewardVault", d.vault], ["RandomBeacon", d.beacon], ["BuybackEngine", d.buyback]]) {
      const c = await ethers.getContractAt(name, addr);
      if ((await c.owner()).toLowerCase() !== newOwner.toLowerCase()) { await (await c.transferOwnership(newOwner)).wait(); console.log(name, "→ pending owner", newOwner, "(must call acceptOwnership)"); }
    }
  }
}
main().catch((e) => { console.error(e); process.exit(1); });

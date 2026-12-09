// Step 1 — BEFORE launching COSM on Montra.
// Deploys BuybackEngine. Use the printed address as the Montra creator-fee recipient (it is fixed at launch).
const { load, save, need, ethers, network } = require("./lib");
async function main() {
  const [deployer] = await ethers.getSigners();
  const owner = deployer.address; // ownership moves to OWNER_ADDRESS in step 3
  const keeper = need("KEEPER_ADDRESS");
  const d = load();
  if (d.buyback) { console.log("BuybackEngine already deployed:", d.buyback); return; }
  const bb = await (await ethers.getContractFactory("BuybackEngine")).deploy(owner, keeper);
  await bb.waitForDeployment();
  d.buyback = await bb.getAddress(); d.network = network.name; save(d);
  console.log("\nBuybackEngine:", d.buyback);
  console.log("→ Launch COSM on Montra with the creator fee recipient set to this address.\n");
}
main().catch((e) => { console.error(e); process.exit(1); });

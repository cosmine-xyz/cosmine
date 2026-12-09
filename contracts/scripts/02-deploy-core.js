// Step 2 — AFTER COSM is live on Montra. Set COSM_ADDRESS in .env.
// Deploys RewardVault, CosmRefinery, RandomBeacon, CosmineGame and wires everything.
const { load, save, need, isArbOrbit, writeAppConfig, ethers, network } = require("./lib");
async function main() {
  const [deployer] = await ethers.getSigners();
  const owner = deployer.address; // ownership moves to OWNER_ADDRESS in step 3
  const d = load();
  const cosm = process.env.COSM_ADDRESS || d.cosm;
  if (!cosm) throw new Error("Set COSM_ADDRESS");
  if (!d.buyback) throw new Error("Run 01-deploy-buyback first");
  const treasury = need("TREASURY_ADDRESS");
  const orbit = Number(process.env.ORBIT_SECONDS || 60);
  const startDelay = Number(process.env.START_DELAY_SECONDS || 300);
  const genesis = Math.floor(Date.now() / 1000) + startDelay;

  const F = (n) => ethers.getContractFactory(n);
  const vault = await (await F("RewardVault")).deploy(cosm, owner); await vault.waitForDeployment();
  const refinery = await (await F("CosmRefinery")).deploy(cosm); await refinery.waitForDeployment();
  const beacon = await (await F("RandomBeacon")).deploy(owner, isArbOrbit()); await beacon.waitForDeployment();
  const game = await (await F("CosmineGame")).deploy(cosm, vault, beacon, refinery, d.buyback, treasury, owner, orbit, genesis);
  await game.waitForDeployment();
  await (await vault.setGame(game)).wait();
  await (await beacon.setGame(game)).wait();
  const bb = await ethers.getContractAt("BuybackEngine", d.buyback);
  if ((await bb.cosm()) === ethers.ZeroAddress) await (await bb.setToken(cosm, vault)).wait();
  if (process.env.MAX_ORBIT_DEPOSIT) await (await game.setMaxOrbitDeposit(ethers.parseEther(process.env.MAX_ORBIT_DEPOSIT))).wait();

  Object.assign(d, { network: network.name, cosm, vault: await vault.getAddress(), refinery: await refinery.getAddress(), beacon: await beacon.getAddress(), game: await game.getAddress(), genesis, orbitSeconds: orbit, deployedAt: new Date().toISOString() });
  save(d); // the server builds /config.json from this file
  console.log("\nGame starts at", new Date(genesis * 1000).toISOString(), "(Orbit 1). Next: keeper `npm run chain:init`, then step 3.\n");
}
main().catch((e) => { console.error(e); process.exit(1); });

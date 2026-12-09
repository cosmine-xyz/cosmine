// Testnet / local only — stands in for Montra: deploys a fixed-supply COSM and a mock swap router.
const { load, save, ethers, network } = require("./lib");
async function main() {
  if (network.name === "elysium") throw new Error("Never deploy mocks on mainnet");
  const [deployer] = await ethers.getSigners();
  const d = load();
  const cosm = await (await ethers.getContractFactory("MockCOSM")).deploy(deployer.address); await cosm.waitForDeployment();
  const router = await (await ethers.getContractFactory("MockRouter")).deploy(cosm, ethers.parseEther("200000")); await router.waitForDeployment();
  await (await cosm.transfer(router, ethers.parseEther("50000000"))).wait();
  d.cosm = await cosm.getAddress(); d.mockRouter = await router.getAddress(); save(d);
  console.log("MockCOSM", d.cosm, "MockRouter", d.mockRouter);
}
main().catch((e) => { console.error(e); process.exit(1); });

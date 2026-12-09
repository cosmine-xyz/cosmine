// Step 4 — move the dev-buy COSM into the RewardVault (no way back out: the vault has no withdraw).
const { load, need, ethers } = require("./lib");
async function main() {
  const d = load();
  const amount = ethers.parseEther(need("VAULT_FUND_COSM"));
  const cosm = await ethers.getContractAt("@openzeppelin/contracts/token/ERC20/IERC20.sol:IERC20", d.cosm);
  await (await cosm.transfer(d.vault, amount)).wait();
  console.log("vault funded:", ethers.formatEther(await cosm.balanceOf(d.vault)), "COSM");
}
main().catch((e) => { console.error(e); process.exit(1); });

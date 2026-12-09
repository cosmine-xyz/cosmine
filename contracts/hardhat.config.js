require("@nomicfoundation/hardhat-toolbox");
require("dotenv").config();
// Use the solc npm package (offline-friendly). Remove this block to let Hardhat download native solc.
const { subtask } = require("hardhat/config");
const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require("hardhat/builtin-tasks/task-names");
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args, hre, runSuper) => {
  if (args.solcVersion === "0.8.24" && process.env.USE_NATIVE_SOLC !== "1") {
    return { compilerPath: require.resolve("solc/soljson.js"), isSolcJs: true, version: "0.8.24", longVersion: "0.8.24+commit.e11b9ed9" };
  }
  return runSuper();
});
const rawPk = (process.env.DEPLOYER_PRIVATE_KEY || "").trim();
const pk = rawPk ? [rawPk.startsWith("0x") || rawPk.startsWith("0X") ? rawPk : "0x" + rawPk] : [];
module.exports = {
  solidity: { version: "0.8.24", settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "cancun" } },
  networks: {
    hardhat: { allowUnlimitedContractSize: false },
    elysiumTestnet: { url: process.env.ELYSIUM_TESTNET_RPC || "https://testnet-rpc.elysium.kinetiq.xyz", chainId: 99801, accounts: pk },
    elysium: { url: process.env.ELYSIUM_RPC || "", chainId: 99901, accounts: pk },
  },
  etherscan: {
    apiKey: { elysiumTestnet: "blockscout", elysium: "blockscout" },
    customChains: [
      { network: "elysiumTestnet", chainId: 99801, urls: { apiURL: "https://elysium.kinetiq.xyz/api", browserURL: "https://elysium.kinetiq.xyz/testnet-explorer" } },
      { network: "elysium", chainId: 99901, urls: { apiURL: process.env.ELYSIUM_EXPLORER_API || "", browserURL: process.env.ELYSIUM_EXPLORER || "" } },
    ],
  },
  sourcify: { enabled: false },
};

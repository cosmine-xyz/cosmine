// Copies contract ABIs to the keeper, comms server and website.
const fs = require("fs"); const path = require("path");
const names = ["CosmineGame", "RewardVault", "CosmRefinery", "RandomBeacon", "BuybackEngine"];
const out = {};
for (const n of names) out[n] = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "artifacts", "contracts", `${n}.sol`, `${n}.json`))).abi;
out.ERC20 = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "artifacts", "@openzeppelin", "contracts", "token", "ERC20", "IERC20.sol", "IERC20.json"))).abi;
const json = JSON.stringify(out);
for (const dir of ["keeper", "comms-server"]) fs.writeFileSync(path.join(__dirname, "..", "..", dir, "abi.json"), json);
fs.writeFileSync(path.join(__dirname, "..", "..", "app", "abi.js"), "window.COSMINE_ABI=" + json + ";\n");
console.log("ABIs exported");

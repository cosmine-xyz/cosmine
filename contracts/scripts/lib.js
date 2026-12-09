const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");

const file = () => path.join(__dirname, "..", "deployments", `${network.name}.json`);
function load() { try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return {}; } }
function save(d) { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), JSON.stringify(d, null, 2)); console.log("saved", file()); }
function need(name) { const v = process.env[name]; if (!v) throw new Error(`Missing env ${name} (see .env.example)`); return v; }
const isArbOrbit = () => [99901, 99801].includes(Number(network.config.chainId));

/** Writes the frontend's runtime config next to the app (../app/config.json). */
function writeAppConfig(d) {
  const cfg = {
    chainId: Number(network.config.chainId || 31337),
    chainName: network.name === "elysium" ? "Elysium" : network.name === "elysiumTestnet" ? "Elysium Testnet" : "Localhost",
    rpcUrl: process.env.PUBLIC_RPC_URL || network.config.url || "http://127.0.0.1:8545",
    explorer: process.env.ELYSIUM_EXPLORER || "",
    commsUrl: process.env.COMMS_URL || "",
    montraUrl: process.env.MONTRA_TOKEN_URL || "",
    addresses: { cosm: d.cosm, game: d.game, vault: d.vault, refinery: d.refinery, beacon: d.beacon, buyback: d.buyback },
  };
  const out = path.join(__dirname, "..", "..", "app", "config.json");
  fs.writeFileSync(out, JSON.stringify(cfg, null, 2));
  console.log("wrote", out);
}
module.exports = { load, save, need, isArbOrbit, writeAppConfig, ethers, network };

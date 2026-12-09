// Creates the operator's secret hash chain and checkpoints. Run ONCE, keep chain.json secret and backed up.
// Prints the anchor (tip of the chain) that step 3 registers on the RandomBeacon.
import { keccak256, toHex } from "viem";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
const FILE = process.env.CHAIN_FILE || path.join(process.cwd(), "data", "chain.json");
fs.mkdirSync(path.dirname(FILE), { recursive: true });
const N = Number(process.env.CHAIN_LENGTH || 1_000_000); // ~1.9 years of 60s Orbits
const STEP = 1000;
if (fs.existsSync(FILE) && !process.argv.includes("--force")) { console.error(FILE + " exists. Use --force to overwrite (this invalidates the registered anchor)."); process.exit(1); }
const seed = toHex(randomBytes(32));
const checkpoints = [seed];
let h = seed;
for (let i = 1; i <= N; i++) { h = keccak256(h); if (i % STEP === 0) checkpoints.push(h); if (i % 100000 === 0) process.stdout.write(`\r${i}/${N}`); }
fs.writeFileSync(FILE, JSON.stringify({ N, STEP, checkpoints }), { mode: 0o600 });
console.log(`\nSaved ${FILE} — keep it secret and back it up.\nAnchor (put this in the BEACON_ANCHOR secret): ${h}`);

import { keccak256 } from "viem";
import fs from "node:fs";
/** valueFor(orbit): preimage revealed for an Orbit, given the anchor index registered on-chain. */
export function loadChain(anchorIndex, file = "chain.json") {
  const { N, STEP, checkpoints } = JSON.parse(fs.readFileSync(file, "utf8"));
  return (orbit) => {
    const k = N - (Number(orbit) - Number(anchorIndex)); // H^k(seed)
    if (k < 0) throw new Error("hash chain exhausted: rotate the operator with a new chain");
    const c = Math.floor(k / STEP); let h = checkpoints[c];
    for (let i = c * STEP; i < k; i++) h = keccak256(h);
    return h;
  };
}

// Cosmine keeper: closes Orbits, reveals randomness, settles, flushes fees and runs buybacks.
// Anyone can call close/settle; only the operator can reveal. Run it 24/7 (pm2, systemd, Railway, Fly...).
import "dotenv/config";
import fs from "node:fs";
import { createPublicClient, createWalletClient, http, defineChain, encodeAbiParameters, parseAbiParameters, encodePacked, formatEther, parseEther, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadChain } from "./chain.js";

const ABI = JSON.parse(fs.readFileSync(new URL("./abi.json", import.meta.url)));
const cfg = JSON.parse(fs.readFileSync(process.env.DEPLOYMENTS || "../contracts/deployments/elysium.json", "utf8"));
const chain = defineChain({ id: Number(process.env.CHAIN_ID || 99901), name: "Elysium", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [process.env.RPC_URL] } } });
const rawKeeperPk = (process.env.KEEPER_PRIVATE_KEY || "").trim();
const account = privateKeyToAccount(rawKeeperPk.startsWith("0x") || rawKeeperPk.startsWith("0X") ? rawKeeperPk : "0x" + rawKeeperPk);
const pub = createPublicClient({ chain, transport: http(process.env.RPC_URL) });
const wallet = createWalletClient({ chain, account, transport: http(process.env.RPC_URL) });
const game = { address: cfg.game, abi: ABI.CosmineGame };
const beacon = { address: cfg.beacon, abi: ABI.RandomBeacon };
const buyback = { address: cfg.buyback, abi: ABI.BuybackEngine };
const log = (...a) => console.log(new Date().toISOString(), ...a);

let valueFor;
async function initChain() {
  const operator = await pub.readContract({ ...beacon, functionName: "operator" });
  if (operator.toLowerCase() !== account.address.toLowerCase()) log("WARNING: keeper is not the beacon operator; it can close/settle but not reveal");
  const anchorIndex = process.env.BEACON_ANCHOR_INDEX ?? cfg.anchorIndex;
  if (anchorIndex === undefined) throw new Error("anchor index unknown: run step 3 (it records anchorIndex in deployments) or set BEACON_ANCHOR_INDEX");
  valueFor = loadChain(anchorIndex, process.env.CHAIN_FILE || "chain.json");
  log("keeper", account.address, "anchor index", anchorIndex);
}

async function send(c, functionName, args = [], extra = {}) {
  const { request } = await pub.simulateContract({ ...c, functionName, args, account, ...extra });
  const hash = await wallet.writeContract(request);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${functionName} reverted`);
  return rc;
}
const errMsg = (e) => { const m = String(e.shortMessage || e.message || e).replace(/\s+/g, " "); const r = m.match(/reason: ([^.]*?)(?: Contract Call| Request Arguments|$)/); return r ? r[1].trim() : m.slice(0, 160); };

let lastNudge = 0;
async function nudgeIfStale() {
  // Arbitrum Orbit chains only produce blocks when there are transactions. If the chain is idle, block.timestamp
  // stops and Orbits cannot close, so the keeper makes a tiny self-transfer to move time forward.
  const b = await pub.getBlock();
  const age = Date.now() / 1000 - Number(b.timestamp);
  if (age > Number(process.env.MAX_BLOCK_AGE || 15) && Date.now() - lastNudge > 12000) {
    lastNudge = Date.now();
    try { const h = await wallet.sendTransaction({ to: account.address, value: 0n }); await pub.waitForTransactionReceipt({ hash: h }); } catch (e) { log("nudge:", errMsg(e)); }
  }
}

async function tick() {
  await nudgeIfStale();
  const [next, cur] = await Promise.all([pub.readContract({ ...game, functionName: "nextSettle" }), pub.readContract({ ...game, functionName: "currentOrbit" })]);
  if (next >= cur) return;
  const ob = await pub.readContract({ ...game, functionName: "orbits", args: [next] });
  const closed = ob[1], settled = ob[2], voided = ob[3];
  if (settled || voided) return;
  if (!closed) {
    try { await send(game, "close"); log("closed up to", (await pub.readContract({ ...game, functionName: "nextSettle" })).toString()); } catch (e) { if (!/not ended/.test(errMsg(e))) log("close:", errMsg(e)); }
    return;
  }
  const [ready] = await pub.readContract({ ...beacon, functionName: "randomFor", args: [next] });
  if (!ready) {
    try { await send(beacon, "reveal", [next, valueFor(next)]); log("revealed", next.toString()); }
    catch (e) {
      const m = errMsg(e);
      if (/expired/.test(m)) { log("reveal window missed for", next.toString(), "→ voiding (refunds)"); try { await send(game, "voidOrbit"); } catch (e2) { log("void:", errMsg(e2)); } }
      else if (/same block/.test(m)) { // Arbitrum-style chains only make blocks when there are transactions: nudge one
        try { const h = await wallet.sendTransaction({ to: account.address, value: 0n }); await pub.waitForTransactionReceipt({ hash: h }); } catch (e2) { log("nudge:", errMsg(e2)); }
      } else log("reveal:", m);
    }
    return;
  }
  try { const rc = await send(game, "settle"); log("settled", next.toString(), "gas", rc.gasUsed.toString()); } catch (e) { log("settle:", errMsg(e)); }
}

// ---------------- buybacks (Uniswap v4 Universal Router: V4_SWAP with SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL)
const BUY_EVERY = Number(process.env.BUYBACK_EVERY_SECONDS || 900);
const MIN_BUY = parseEther(process.env.BUYBACK_MIN_HYPE || "0.5");
const SLIPPAGE_BPS = BigInt(process.env.BUYBACK_SLIPPAGE_BPS || 300);
let lastBuy = 0;
function poolKey() {
  // Montra pools pair native HYPE (address 0) with COSM through Montra's hook. Fill these from the pool's Initialize event.
  return { currency0: zeroAddress, currency1: cfg.cosm, fee: Number(process.env.POOL_FEE), tickSpacing: Number(process.env.POOL_TICK_SPACING), hooks: process.env.POOL_HOOKS };
}
const KEY = "(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)";
async function quote(amountIn) {
  if (process.env.QUOTER) {
    const QABI = [{ type: "function", name: "quoteExactInputSingle", stateMutability: "nonpayable", inputs: [{ type: "tuple", name: "params", components: [{ type: "tuple", name: "poolKey", components: [{ type: "address", name: "currency0" }, { type: "address", name: "currency1" }, { type: "uint24", name: "fee" }, { type: "int24", name: "tickSpacing" }, { type: "address", name: "hooks" }] }, { type: "bool", name: "zeroForOne" }, { type: "uint128", name: "exactAmount" }, { type: "bytes", name: "hookData" }] }], outputs: [{ type: "uint256", name: "amountOut" }, { type: "uint256", name: "gasEstimate" }] }];
    const { result } = await pub.simulateContract({ address: process.env.QUOTER, abi: QABI, functionName: "quoteExactInputSingle", args: [{ poolKey: poolKey(), zeroForOne: true, exactAmount: amountIn, hookData: "0x" }] });
    return result[0];
  }
  throw new Error("set QUOTER (Uniswap v4 Quoter on Elysium) to price buybacks");
}
function buildV4Swap(amountIn, minOut) {
  const k = poolKey();
  const actions = encodePacked(["uint8", "uint8", "uint8"], [0x06, 0x0c, 0x0f]);
  const p0 = encodeAbiParameters(parseAbiParameters(`(${KEY} poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,bytes hookData)`), [{ poolKey: k, zeroForOne: true, amountIn, amountOutMinimum: minOut, hookData: "0x" }]);
  const p1 = encodeAbiParameters(parseAbiParameters("address,uint256"), [k.currency0, amountIn]);
  const p2 = encodeAbiParameters(parseAbiParameters("address,uint256"), [k.currency1, minOut]);
  const input = encodeAbiParameters(parseAbiParameters("bytes,bytes[]"), [actions, [p0, p1, p2]]);
  const URABI = [{ type: "function", name: "execute", stateMutability: "payable", inputs: [{ type: "bytes" }, { type: "bytes[]" }, { type: "uint256" }], outputs: [] }];
  return { abi: URABI, args: ["0x10", [input], BigInt(Math.floor(Date.now() / 1000) + 300)] };
}
async function buybacks() {
  if (Date.now() - lastBuy < BUY_EVERY * 1000) return; lastBuy = Date.now();
  try { await send(game, "flushFees"); } catch (e) { log("flushFees:", errMsg(e)); }
  if (process.env.MONTRA_FEE_SOURCE && process.env.MONTRA_CLAIM_CALLDATA) { try { await send(buyback, "claimFees", [process.env.MONTRA_FEE_SOURCE, process.env.MONTRA_CLAIM_CALLDATA]); } catch (e) { log("claimFees:", errMsg(e)); } }
  if (!process.env.SWAP_ROUTER) return;
  const bal = await pub.getBalance({ address: cfg.buyback });
  const max = await pub.readContract({ ...buyback, functionName: "maxHypePerBuy" });
  const amountIn = bal > max ? max : bal;
  if (amountIn < MIN_BUY) return;
  try {
    const out = await quote(amountIn);
    const minOut = (out * (10000n - SLIPPAGE_BPS)) / 10000n;
    const { encodeFunctionData } = await import("viem");
    const sw = buildV4Swap(amountIn, minOut);
    const data = encodeFunctionData({ abi: sw.abi, functionName: "execute", args: sw.args });
    const rc = await send(buyback, "buy", [process.env.SWAP_ROUTER, data, amountIn, minOut]);
    log("buyback", formatEther(amountIn), "HYPE → ≥", formatEther(minOut), "COSM", rc.transactionHash);
  } catch (e) { log("buyback:", errMsg(e)); }
}

await initChain();
const every = Number(process.env.TICK_MS || 5000);
for (;;) {
  try { await tick(); await buybacks(); } catch (e) { log("tick:", errMsg(e)); }
  await new Promise((r) => setTimeout(r, every));
}

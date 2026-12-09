// Cosmine — unified Node server:
//   • serves the website (app/)
//   • serves /config.json built from the deployment file + Secrets (no manual editing)
//   • /api/* : Comms chat (wallet sign-in verified here), live feed over WebSocket, Orbit stats
//   • optionally runs the keeper bot as a child process (RUN_KEEPER=1)
import "dotenv/config";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { createPublicClient, http as vhttp, defineChain, verifyMessage, isAddress, getAddress, parseAbiItem, formatEther, toFunctionSelector } from "viem";
import { PAGES } from "../app/seo.js";
import { normalizeSiteUrl, isPublicHost, renderSeo, robots, sitemap } from "./seo.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = path.join(ROOT, "app");
const SITE_URL = normalizeSiteUrl(process.env.PUBLIC_SITE_URL || "");
const INDEX_HTML = fs.readFileSync(path.join(APP, "index.html"), "utf8");
const DATA_DIR = path.join(ROOT, "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

const PORT = Number(process.env.PORT || 3000);
const NETWORK = process.env.NETWORK || "elysium";
const DEPLOYMENTS = process.env.DEPLOYMENTS || path.join(ROOT, "contracts", "deployments", `${NETWORK}.json`);
const CHAIN_ID = Number(process.env.CHAIN_ID || (NETWORK === "elysiumTestnet" ? 99801 : 99901));
const MAX = 240, KEEP = 500, RATE_MS = 3000;

const readDeployments = () => { try { return JSON.parse(fs.readFileSync(DEPLOYMENTS, "utf8")); } catch { return null; } };

// ---------------------------------------------------------------- website config
function siteConfig() {
  const d = readDeployments();
  if (!d || !d.game) return null; // → website runs its demo
  return {
    chainId: CHAIN_ID,
    chainName: NETWORK === "elysiumTestnet" ? "Elysium Testnet" : "Elysium",
    rpcUrl: process.env.PUBLIC_RPC_URL || process.env.RPC_URL,
    explorer: process.env.EXPLORER_URL || "",
    commsUrl: "/api",
    montraUrl: process.env.MONTRA_TOKEN_URL || "",
    addresses: { cosm: d.cosm, game: d.game, vault: d.vault, refinery: d.refinery, beacon: d.beacon, buyback: d.buyback },
  };
}

// ---------------------------------------------------------------- chat storage
const DATA = path.join(DATA_DIR, "messages.jsonl");
let messages = [];
if (fs.existsSync(DATA)) messages = fs.readFileSync(DATA, "utf8").trim().split("\n").filter(Boolean).slice(-KEEP).map((l) => JSON.parse(l));
function append(m) {
  messages.push(m); if (messages.length > KEEP) messages = messages.slice(-KEEP);
  fs.appendFileSync(DATA, JSON.stringify(m) + "\n");
  broadcast({ type: "msg", msg: m });
}

// ---------------------------------------------------------------- wallet sign-in
const nonces = new Map();   // nonce -> { exp, domain }
const sessions = new Map(); // token -> { address, exp }
const lastPost = new Map();
const lastPostIp = new Map();
const now = () => Date.now();
const TOKEN_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const signToken = (address, verified = false) => {
  const payload = Buffer.from(JSON.stringify({ address: getAddress(address), verified, exp: now() + 7 * 24 * 3600_000 })).toString("base64url");
  const sig = crypto.createHmac("sha256", TOKEN_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
};
const verifyToken = (token) => {
  if (!token) return null;
  const mem = sessions.get(token);
  if (mem && mem.exp >= now()) return mem;
  const parts = String(token).split(".");
  if (parts.length !== 2) return null;
  const expected = crypto.createHmac("sha256", TOKEN_SECRET).update(parts[0]).digest("base64url");
  if (parts[1].length !== expected.length || !crypto.timingSafeEqual(Buffer.from(parts[1]), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (!data || !isAddress(data.address) || data.exp < now()) return null;
    return { address: getAddress(data.address), verified: !!data.verified, exp: data.exp };
  } catch { return null; }
};
const ipOf = (req) => String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim() || "unknown";
setInterval(() => { const t = now(); for (const [k, v] of nonces) if (v.exp < t) nonces.delete(k); for (const [k, v] of sessions) if (v.exp < t) sessions.delete(k); }, 60_000);
const hostOf = (req) => process.env.SIWE_DOMAIN || String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();

// ---------------------------------------------------------------- http helpers
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".webp": "image/webp", ".woff2": "font/woff2" };
const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((ok, no) => { let b = ""; req.on("data", (c) => { b += c; if (b.length > 10_000) { no(new Error("too big")); req.destroy(); } }); req.on("end", () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { no(e); } }); });
const clean = (t) => String(t || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX);

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname); if (rel === "/" || rel === "") rel = "/index.html";
  const file = path.normalize(path.join(APP, rel));
  if (!file.startsWith(APP)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("Not found"); }
    const ext = path.extname(file).toLowerCase();
    const cache = ext === ".html" ? "no-cache" : "public, max-age=3600";
    res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": cache });
    fs.createReadStream(file).pipe(res);
  });
}

async function api(req, res, p) {
  if (p === "/api/health") return json(res, 200, { ok: true, live: !!siteConfig() });
  if (p === "/api/messages" && req.method === "GET") return json(res, 200, { messages: messages.slice(-Number(new URL(req.url, "http://x").searchParams.get("limit") || 100)) });
  if (p === "/api/auth/nonce") {
    const n = crypto.randomBytes(16).toString("hex"); const domain = hostOf(req);
    nonces.set(n, { exp: now() + 10 * 60_000, domain }); return json(res, 200, { nonce: n, domain });
  }
  if (p === "/api/auth/connect" && req.method === "POST") {
    const { address } = await readBody(req);
    if (!isAddress(address)) return json(res, 400, { error: "valid wallet address required" });
    const addr = getAddress(address);
    const token = signToken(addr, false);
    return json(res, 200, { token, address: addr });
  }
  if (p === "/api/auth/verify" && req.method === "POST") {
    const { address, message, signature } = await readBody(req);
    if (!isAddress(address) || typeof message !== "string" || typeof signature !== "string") return json(res, 400, { error: "bad request" });
    const nonce = (message.match(/Nonce: ([0-9a-f]{32})/) || [])[1];
    const entry = nonce && nonces.get(nonce);
    if (!entry) return json(res, 400, { error: "sign-in expired, try again" });
    if (!message.startsWith(`${entry.domain} wants you to sign in`) || !message.toLowerCase().includes(address.toLowerCase())) return json(res, 400, { error: "wrong message" });
    nonces.delete(nonce);
    if (!(await verifyMessage({ address, message, signature }))) return json(res, 401, { error: "bad signature" });
    const addr = getAddress(address);
    const token = signToken(addr, true);
    sessions.set(token, { address: addr, verified: true, exp: now() + 7 * 24 * 3600_000 });
    return json(res, 200, { token, address: addr });
  }
  if (p === "/api/messages" && req.method === "POST") {
    const s = verifyToken(String(req.headers.authorization || "").replace("Bearer ", "").trim());
    if (!s) return json(res, 401, { error: "connect your wallet to post" });
    const ip = ipOf(req);
    if (now() - (lastPost.get(s.address) || 0) < RATE_MS || now() - (lastPostIp.get(ip) || 0) < 1500) return json(res, 429, { error: "slow down a little" });
    const text = clean((await readBody(req)).text);
    if (!text) return json(res, 400, { error: "empty message" });
    lastPost.set(s.address, now());
    lastPostIp.set(ip, now());
    const m = { id: crypto.randomUUID(), addr: s.address, text, t: now() };
    append(m); return json(res, 200, { ok: true, msg: m });
  }
  if (p === "/api/stats/orbits") return json(res, 200, { orbits: stats.orbits.slice(-50).reverse() });
  if (p === "/api/stats/miners") return json(res, 200, { miners: [...stats.miners.entries()].sort((a, b) => b[1].hype - a[1].hype).slice(0, 20).map(([addr, v]) => ({ addr, ...v })) });
  if (p === "/api/stats/state") return liveState ? json(res, 200, liveState) : json(res, 503, { error: "syncing" });
  if (p === "/api/stats/txs") {
    const key = new URL(req.url, "http://x").searchParams.get("contract") || "game";
    const data = await getLiveTxs(key);
    return data ? json(res, 200, data) : json(res, 503, { error: "explorer unavailable" });
  }
  json(res, 404, { error: "not found" });
}

const txCache = new Map(); // key -> { ts, data }
const SCAN_META = {
  game: { name: "CosmineGame", field: "game" },
  refinery: { name: "CosmRefinery", field: "refinery" },
  vault: { name: "RewardVault", field: "vault" },
  beacon: { name: "RandomBeacon", field: "beacon" },
  buyback: { name: "BuybackEngine", field: "buyback" },
};
const SELECTORS = (() => {
  const map = new Map();
  try {
    const abis = JSON.parse(fs.readFileSync(path.join(ROOT, "server", "abi.json"), "utf8"));
    for (const abi of Object.values(abis)) {
      if (!Array.isArray(abi)) continue;
      for (const item of abi) {
        if (item?.type === "function") {
          try { map.set(toFunctionSelector(item).toLowerCase(), item.name); } catch {}
        }
      }
    }
  } catch {}
  return map;
})();
const prettyMethod = (fn, input) => {
  const sel = input && input.length >= 10 ? String(input).slice(0, 10).toLowerCase() : "";
  const raw = String(fn || "").split("(")[0].trim() || SELECTORS.get(sel) || "";
  if (raw) {
    const map = {
      drill: "Drill", claim: "Claim", closeOrbit: "Close Orbit", settleOrbit: "Settle Orbit",
      requestScan: "Scan Tile", lock: "Lock COSM", release: "Release COSM", withdraw: "Withdraw",
      reveal: "Reveal Seed", commit: "Commit", executeBuyback: "Buyback", setGame: "Setup",
      settle: "Settle Orbit", close: "Close Orbit", refund: "Refund",
    };
    return map[raw] || raw;
  }
  if (!input || input === "0x") return "Transfer";
  return sel || "Call";
};
async function getLiveTxs(key) {
  const meta = SCAN_META[key] || SCAN_META.game;
  const cfg = siteConfig();
  const address = cfg?.addresses?.[meta.field];
  if (!address) return null;
  const cached = txCache.get(meta.field);
  if (cached && now() - cached.ts < 5000) return cached.data;
  const explorer = (cfg.explorer || "https://elysium.kinetiq.xyz/explorer").replace(/\/$/, "");
  const apiBase = process.env.ELYSIUM_EXPLORER_API || `${explorer}/api`;
  try {
    const [txRes, balRes] = await Promise.all([
      fetch(`${apiBase}?module=account&action=txlist&address=${address}&sort=desc&page=1&offset=40`).then((r) => r.json()),
      fetch(`${apiBase}?module=account&action=balance&address=${address}`).then((r) => r.json()),
    ]);
    const list = Array.isArray(txRes.result) ? txRes.result : [];
    const txs = list.map((tx) => ({
      hash: tx.hash,
      block: Number(tx.blockNumber || 0),
      time: Number(tx.timeStamp || 0) * 1000,
      from: tx.from,
      to: tx.to || address,
      valueHype: Number(formatEther(BigInt(tx.value || "0"))),
      method: prettyMethod(tx.functionName, tx.input),
      ok: tx.isError !== "1" && tx.txreceipt_status !== "0",
      gasUsed: Number(tx.gasUsed || 0),
    }));
    const balanceHype = balRes && balRes.result && /^\d+$/.test(String(balRes.result))
      ? Number(formatEther(BigInt(balRes.result))) : 0;
    const data = {
      contract: meta.field,
      name: meta.name,
      address,
      explorer,
      explorerUrl: `${explorer}/address/${address}`,
      balanceHype,
      latestBlock: txs[0]?.block || 0,
      updatedAt: now(),
      txs,
    };
    txCache.set(meta.field, { ts: now(), data });
    return data;
  } catch (e) {
    if (cached) return cached.data;
    return null;
  }
}

const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  try {
    const indexable = isPublicHost(req, SITE_URL);
    if (!indexable) res.setHeader("X-Robots-Tag", "noindex, nofollow");
    if (p === "/robots.txt") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" });
      return res.end(robots(SITE_URL, indexable));
    }
    if (p === "/sitemap.xml") {
      const xml = sitemap(SITE_URL);
      res.writeHead(xml ? 200 : 503, { "content-type": xml ? "application/xml; charset=utf-8" : "text/plain; charset=utf-8", "cache-control": "no-cache" });
      return res.end(xml || "Cosmine sitemap will be available when the official site URL is configured.");
    }
    if (p === "/index.html" || (p !== "/" && p.endsWith("/") && PAGES[p.slice(0, -1)])) {
      res.writeHead(308, { location: p === "/index.html" ? "/" : p.slice(0, -1) });
      return res.end();
    }
    if (PAGES[p] && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
      return res.end(req.method === "HEAD" ? undefined : renderSeo(INDEX_HTML, p, SITE_URL, indexable));
    }
    if (p === "/config.json") { const c = siteConfig(); return c ? json(res, 200, c) : json(res, 404, { demo: true }); }
    if (p.startsWith("/api/")) return await api(req, res, p);
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
    serveStatic(req, res, p);
  } catch (e) { console.error(e); json(res, 500, { error: "server error" }); }
});

// ---------------------------------------------------------------- live feed
const wss = new WebSocketServer({ server, path: "/api/ws" });
wss.on("connection", (ws) => ws.send(JSON.stringify({ type: "history", messages: messages.slice(-100) })));
function broadcast(obj) { const s = JSON.stringify(obj); for (const c of wss.clients) if (c.readyState === 1) c.send(s); }

// ---------------------------------------------------------------- chain watcher (system events + stats + cached live state)
const stats = { orbits: [], miners: new Map() };
const NAMES = ["Void", "Rock", "Iron", "Cobalt", "Platinum", "Stellarite"];
const SERVER_ABI = JSON.parse(fs.readFileSync(path.join(ROOT, "server", "abi.json"), "utf8"));
const ERC20_SUPPLY_ABI = [{ type: "function", name: "totalSupply", inputs: [], outputs: [{ type: "uint256" }], stateMutability: "view" }];
const DEAD_ADDR = "0x000000000000000000000000000000000000dEaD";
let liveState = null;
let totalDeployedHype = 0;

async function refreshLiveState(pub, d) {
  const game = { address: d.game, abi: SERVER_ABI.CosmineGame };
  const vault = { address: d.vault, abi: SERVER_ABI.RewardVault };
  const refinery = { address: d.refinery, abi: SERVER_ABI.CosmRefinery };
  const buyback = { address: d.buyback, abi: SERVER_ABI.BuybackEngine };
  const cosm = { address: d.cosm, abi: SERVER_ABI.ERC20 };
  const read = (c, functionName, args = []) => pub.readContract({ ...c, functionName, args });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const orbitLength = Number(d.orbitSeconds || await read(game, "orbitLength"));
  const genesis = Number(d.genesis || await read(game, "genesis"));
  const cur = BigInt(Math.max(1, Math.floor((Date.now() / 1000 - genesis) / orbitLength) + 1));

  const sector = await read(game, "sectorFor", [cur]);
  await sleep(120);
  const [ids, totals, miners] = await read(game, "orbitTiles", [cur]);
  await sleep(120);
  const neb = await read(game, "nebulaHype");
  const next = await read(game, "nextSettle");
  await sleep(120);
  const vaultBal = await read(cosm, "balanceOf", [d.vault]);
  const burned = await read(cosm, "balanceOf", [DEAD_ADDR]);
  await sleep(120);
  const totalSupply = await pub.readContract({ address: d.cosm, abi: ERC20_SUPPLY_ABI, functionName: "totalSupply" });
  const locked = await read(refinery, "totalLocked");
  await sleep(120);
  const bought = await read(buyback, "totalCosmBought");
  const spent = await read(buyback, "totalHypeSpent");
  await sleep(120);
  const rate = await read(vault, "rate");
  const scanPrice = await read(game, "scanPrice");
  await sleep(120);
  const scansNow = await read(game, "scansOf", [cur]);
  const hex = await read(game, "sectorMap", [sector]);

  const scanned = [];
  for (let i = 0; i < 1024; i++) {
    const b = parseInt(hex.substr(2 + i * 2, 2), 16);
    if ((b >> 4) === 1) {
      const inf = await read(game, "tileInfo", [sector, i]);
      scanned.push({ tile: i, scanner: inf.scanner, exclusiveUntil: Number(inf.exclusiveUntil) });
    }
  }

  liveState = {
    orbit: Number(cur),
    orbitLength,
    genesis,
    sector: Number(sector),
    nextSettle: Number(next),
    nebulaHype: neb.toString(),
    totalSupply: totalSupply.toString(),
    vaultBal: vaultBal.toString(),
    burned: burned.toString(),
    totalLocked: locked.toString(),
    bought: bought.toString(),
    hypeSpent: spent.toString(),
    protocolRevenueHype: totalDeployedHype * 0.03,
    rate: Number(rate),
    scanPrice: scanPrice.toString(),
    orbitTiles: {
      ids: ids.map(Number),
      totals: totals.map((v) => v.toString()),
      miners: miners.map(Number),
    },
    scansNow: scansNow.map((x) => ({ who: x.who, tile: Number(x.tile) })),
    sectorMap: hex,
    scanned,
    updatedAt: now(),
  };
}

async function watch() {
  const d = readDeployments();
  if (!d || !d.game || !process.env.RPC_URL) { console.log("chain watcher idle: deploy the contracts and set RPC_URL"); setTimeout(watch, 30_000); return; }
  const chain = defineChain({ id: CHAIN_ID, name: "Elysium", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [process.env.RPC_URL] } } });
  const pub = createPublicClient({ chain, transport: vhttp(process.env.RPC_URL) });
  const ev = {
    tile: parseAbiItem("event TileResolved(uint256 indexed orbit, uint256 indexed sector, uint16 tile, uint8 grade, bool collapsed)"),
    settled: parseAbiItem("event OrbitSettled(uint256 indexed orbit, uint256 total, uint256 potNet, uint256 weight, uint256 cosmMiners)"),
    drilled: parseAbiItem("event Drilled(uint256 indexed orbit, address indexed miner, uint16[] tiles, uint256 amountEach)"),
    neb: parseAbiItem("event NebulaPaid(uint256 indexed orbit, uint256 hype, uint256 cosm)"),
  };
  let from = BigInt(process.env.START_BLOCK || 0) || ((await pub.getBlockNumber()) - 500n);
  if (from < 0n) from = 0n;
  const best = new Map();
  const sys = (text) => append({ id: crypto.randomUUID(), sys: true, text, t: now() });
  console.log("chain watcher on", d.game);
  try { await refreshLiveState(pub, d); } catch (e) { console.error("state:", e.shortMessage || e.message); }
  for (;;) {
    try {
      await refreshLiveState(pub, d);
      const head = await pub.getBlockNumber();
      if (head >= from) {
        const to = head - from > 1500n ? from + 1500n : head;
        const [tiles, settled, drilled, neb] = await Promise.all(Object.values(ev).map((e) => pub.getLogs({ address: d.game, event: e, fromBlock: from, toBlock: to })));
        for (const l of drilled) { const a = l.args.miner; const m = stats.miners.get(a) || { hype: 0, tiles: 0 }; m.hype += (Number(l.args.amountEach) / 1e18) * l.args.tiles.length; m.tiles += l.args.tiles.length; stats.miners.set(a, m); }
        for (const l of tiles) {
          const o = Number(l.args.orbit), x = l.args.tile % 32, y = Math.floor(l.args.tile / 32);
          best.set(o, Math.max(best.get(o) ?? -1, l.args.collapsed ? -1 : l.args.grade));
          if (l.args.collapsed) sys(`Collapse at @${x},${y} in Orbit #${o}`); else if (l.args.grade === 5) sys(`Stellarite struck at @${x},${y} in Orbit #${o}`);
        }
        for (const l of settled) { const o = Number(l.args.orbit); const tot = Number(l.args.total) / 1e18; totalDeployedHype += tot; stats.orbits.push({ orbit: o, total: tot, pot: Number(l.args.potNet) / 1e18, cosm: Number(l.args.cosmMiners) / 1e18, best: best.has(o) && best.get(o) >= 0 ? NAMES[best.get(o)] : null, t: now() }); if (stats.orbits.length > 500) stats.orbits.shift(); }
        for (const l of neb) sys(`Nebula Pot paid out in Orbit #${Number(l.args.orbit)}`);
        from = to + 1n;
      }
    } catch (e) { console.error("watch:", e.shortMessage || e.message); }
    await new Promise((r) => setTimeout(r, 10_000));
  }
}

// ---------------------------------------------------------------- keeper (child process, auto-restart)
function startKeeper() {
  if (process.env.RUN_KEEPER !== "1") { console.log("keeper off (set RUN_KEEPER=1 to run it here)"); return; }
  const missing = ["KEEPER_PRIVATE_KEY", "RPC_URL"].filter((k) => !process.env[k]);
  const chainFile = process.env.CHAIN_FILE || path.join(ROOT, "data", "chain.json");
  if (missing.length || !fs.existsSync(chainFile) || !readDeployments()?.game) {
    console.log("keeper waiting:", missing.length ? `missing ${missing.join(", ")}` : !fs.existsSync(chainFile) ? "run `npm run chain:init` first" : "contracts not deployed yet");
    setTimeout(startKeeper, 30_000); return;
  }
  const child = fork(path.join(ROOT, "server", "keeper.js"), [], { env: { ...process.env, DEPLOYMENTS, CHAIN_FILE: chainFile, CHAIN_ID: String(CHAIN_ID) } });
  child.on("exit", (code) => { console.log("keeper exited", code, "→ restarting in 5 s"); setTimeout(startKeeper, 5000); });
}

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Cosmine on :${PORT} · network ${NETWORK} · ${siteConfig() ? "LIVE (contracts found)" : "DEMO (no deployment yet)"}`);
  watch(); startKeeper();
});

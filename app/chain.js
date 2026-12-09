// Live mode: when config.json holds deployed contract addresses, this module connects the app to Elysium.
// Without config (or in the preview) the page keeps running its built-in demo simulation.
import { createPublicClient, createWalletClient, custom, http, defineChain, formatEther, parseEther, getAddress } from "./vendor/viem.js";
import { chooseWallet, ensureElysium, readWallet } from "./wallet.js";
import { updateMetadata } from "./seo.js";

updateMetadata(location.pathname);

const C = window.__cos;
const ABI = window.COSMINE_ABI;
const DEAD = "0x000000000000000000000000000000000000dEaD";
const num = (v) => Number(formatEther(v));

async function boot() {
  if (!C || !ABI) return;
  let cfg;
  try { const r = await fetch("config.json", { cache: "no-store" }); if (!r.ok) return; cfg = await r.json(); } catch { return; }
  if (!cfg?.addresses?.game) return;

  const chain = defineChain({
    id: cfg.chainId, name: cfg.chainName || "Elysium",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
    blockExplorers: cfg.explorer ? { default: { name: "Explorer", url: cfg.explorer } } : undefined,
  });
  const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl, { batch: true }) });
  const A = cfg.addresses;
  const game = { address: A.game, abi: ABI.CosmineGame };
  const vault = { address: A.vault, abi: ABI.RewardVault };
  const refinery = { address: A.refinery, abi: ABI.CosmRefinery };
  const buyback = { address: A.buyback, abi: ABI.BuybackEngine };
  const cosm = { address: A.cosm, abi: ABI.ERC20 };
  const read = (c, functionName, args = []) => pub.readContract({ ...c, functionName, args });

  const apiBaseBoot = cfg.commsUrl ? new URL(cfg.commsUrl, location.href).href.replace(/\/$/, "") : "/api";
  let bootSnap = null;
  try { const r = await fetch(apiBaseBoot + "/stats/state", { cache: "no-store" }); if (r.ok) bootSnap = await r.json(); } catch {}
  const [orbitLength, genesis] = bootSnap && bootSnap.orbitLength && bootSnap.genesis
    ? [BigInt(bootSnap.orbitLength), BigInt(bootSnap.genesis)]
    : await Promise.all([read(game, "orbitLength"), read(game, "genesis")]);
  const S = C.S, tiles = C.tiles, G = C.G;
  // Clear initial simulated demo state immediately before live reads populate.
  for (let i = 0; i < tiles.length; i++) { tiles[i].s = 0; tiles[i].g = 0; tiles[i].ex = 0; tiles[i].mine = false; }
  const initialOrbit = Math.max(1, Math.floor((Date.now() / 1000 - Number(genesis)) / Number(orbitLength)) + 1);
  Object.assign(S, {
    orbit: initialOrbit, len: Number(orbitLength), hype: 0, cosm: 0,
    cH: 0, cC: 0, staked: 0, yld: 0, pend: 0, canWithdraw: false,
    neb: 0, vault: 0, burn: 0, totalLocked: 0, bought: 0, hypeSpent: 0,
    totalSupply: 1e9, rev: 0, log: [], bb: [], minersC: {}, best: {},
    deps: [], scan: -1,
  });
  let account = null, wallet = null, provider = null;
  let lastOrbit = 0n, lastNext = 0n, mapSector = -1, mapStamp = 0;
  const myPos = new Map(); // orbit -> positions, to report results when it settles

  const api = {
    cfg, endsAt: Number(genesis) + Number(orbitLength), comms: null,
    connect, drill, scan, claim, claimRefinery, lock, release, withdraw,
  };

  // ---------------- wallet (EIP-6963 discovery, falls back to window.ethereum)
  let connecting = false, unbindWallet = () => {};
  async function connect() {
    if (connecting) return false;
    connecting = true;
    try {
      const selected = await chooseWallet();
      if (!selected) return false;
      unbindWallet();
      provider = selected;
      const state = await readWallet(provider, cfg);
      account = getAddress(state.address);
      wallet = createWalletClient({ account, chain, transport: custom(provider) });
      S.addr = account.toLowerCase();
      S.walletChainId = state.chainId;
      S.walletBalance = state.balance;
      C.setWalletLabel(C.short(account) + " · " + chain.name);
      const invalidate = () => {
        account = null; wallet = null; S.addr = null; S.walletChainId = null; S.walletBalance = null;
        C.stopAuto(); C.setWalletLabel("Connect wallet");
        if (api.comms) api.comms.dropSession();
        C.renderId();
      };
      provider.on?.("accountsChanged", invalidate);
      provider.on?.("chainChanged", invalidate);
      provider.on?.("disconnect", invalidate);
      unbindWallet = () => {
        provider.removeListener?.("accountsChanged", invalidate);
        provider.removeListener?.("chainChanged", invalidate);
        provider.removeListener?.("disconnect", invalidate);
      };
      if (api.comms) api.comms.syncWallet(account);
      C.renderId(); await poll(true); return true;
    } catch (e) {
      account = null; wallet = null; S.addr = null; S.walletChainId = null; S.walletBalance = null;
      C.setWalletLabel("Connect wallet"); C.renderId(); C.toast(errText(e)); return false;
    } finally { connecting = false; }
  }
  async function ensureChain() {
    return ensureElysium(provider, cfg);
  }
  const errText = (e) => { const m = e?.shortMessage || e?.details || e?.message || "Transaction failed"; if (/rejected|denied/i.test(m)) return "You rejected the request in your wallet."; const r = m.match(/reverted with the following reason:\s*(.*)/); return (r ? r[1] : m).split("\n")[0].slice(0, 140); };
  async function tx(label, c, functionName, args = [], value) {
    if (!account && !(await connect())) return false;
    try {
      await ensureChain();
      if (!account || !wallet) throw new Error("Wallet changed. Connect again before sending a transaction.");
      C.toast("Confirm in your wallet…");
      const { request } = await pub.simulateContract({ ...c, functionName, args, value, account });
      const hash = await wallet.writeContract(request);
      C.toast(label + " sent, waiting for the block…");
      const rc = await pub.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new Error("Transaction reverted");
      C.toast(label + " confirmed"); await poll(true); return true;
    } catch (e) { C.toast(errText(e)); return false; }
  }
  async function approveIfNeeded(spender, amount) {
    const al = await read(cosm, "allowance", [account, spender]);
    if (al >= amount) return true;
    return tx("Approval", cosm, "approve", [spender, amount]);
  }

  // ---------------- writes
  async function drill(list, a) {
    const each = parseEther(String(a));
    const ok = await tx(`Drill on ${list.length} asteroid${list.length > 1 ? "s" : ""}`, game, "drill", [list.map(Number), each], each * BigInt(list.length));
    if (!ok) C.stopAuto();
    return ok;
  }
  async function scan(tile) {
    if (!account && !(await connect())) return false;
    const price = await read(game, "scanPrice");
    if (!(await approveIfNeeded(A.game, price))) return false;
    return tx("Scan", game, "scan", [tile]);
  }
  function claim() { return tx("Claim", game, "claim", [200n]); }
  function claimRefinery() { return tx("Refinery claim", refinery, "claim"); }
  async function lock(v) { if (!account && !(await connect())) return false; const amt = parseEther(String(v)); if (!(await approveIfNeeded(A.refinery, amt))) return false; return tx("Lock", refinery, "lock", [amt]); }
  function release(v) { return tx("Release request", refinery, "requestRelease", [parseEther(String(v))]); }
  function withdraw() { return tx("Withdraw", refinery, "withdraw"); }

  // ---------------- reads (cached server snapshot for public state; direct RPC only for connected wallet)
  async function poll(force) {
    try {
      const apiBase = cfg.commsUrl ? new URL(cfg.commsUrl, location.href).href.replace(/\/$/, "") : "/api";
      let snap = null;
      try {
        const r = await fetch(apiBase + "/stats/state", { cache: "no-store" });
        if (r.ok) snap = await r.json();
      } catch { /* fallback below */ }

      const cur = BigInt(Math.max(1, Math.floor((Date.now() / 1000 - Number(genesis)) / Number(orbitLength)) + 1));
      let ids, totals, miners, neb, next, vaultBal, burned, locked, bought, spent, rate, scanPrice, scansNow;

      if (snap && snap.sectorMap) {
        ids = snap.orbitTiles.ids.map(BigInt);
        totals = snap.orbitTiles.totals.map(BigInt);
        miners = snap.orbitTiles.miners.map(BigInt);
        neb = BigInt(snap.nebulaHype);
        next = BigInt(snap.nextSettle);
        vaultBal = BigInt(snap.vaultBal);
        burned = BigInt(snap.burned);
        locked = BigInt(snap.totalLocked);
        bought = BigInt(snap.bought);
        spent = BigInt(snap.hypeSpent);
        rate = BigInt(snap.rate);
        scanPrice = BigInt(snap.scanPrice);
        scansNow = snap.scansNow || [];

        const hex = snap.sectorMap;
        for (let i = 0; i < G * G; i++) {
          const b = parseInt(hex.substr(2 + i * 2, 2), 16);
          const t = tiles[i]; t.s = b >> 4; t.g = b & 15; t.ex = 0; t.mine = false;
        }
        for (const inf of (snap.scanned || [])) {
          const t = tiles[inf.tile];
          if (!t) continue;
          t.ex = inf.exclusiveUntil >= Number(cur) ? inf.exclusiveUntil - Number(cur) + 1 : 0;
          t.mine = !!account && inf.scanner.toLowerCase() === account.toLowerCase();
        }
        mapSector = snap.sector; mapStamp = Date.now();
      } else {
        const sector = await read(game, "sectorFor", [cur]);
        const base = await Promise.all([
          read(game, "orbitTiles", [cur]), read(game, "nebulaHype"), read(game, "nextSettle"),
          read(cosm, "balanceOf", [A.vault]), read(cosm, "balanceOf", [DEAD]), read(refinery, "totalLocked"),
          read(buyback, "totalCosmBought"), read(buyback, "totalHypeSpent"), read(vault, "rate"), read(game, "scanPrice"), read(game, "scansOf", [cur]),
        ]);
        [[ids, totals, miners], neb, next, vaultBal, burned, locked, bought, spent, rate, scanPrice, scansNow] = base;
        if (force || Number(sector) !== mapSector || next !== lastNext || Date.now() - mapStamp > 15000) {
          const hex = await read(game, "sectorMap", [sector]);
          const scannedIdx = [];
          for (let i = 0; i < G * G; i++) { const b = parseInt(hex.substr(2 + i * 2, 2), 16); const t = tiles[i]; t.s = b >> 4; t.g = b & 15; t.ex = 0; t.mine = false; if (t.s === 1) scannedIdx.push(i); }
          const infos = await Promise.all(scannedIdx.map((i) => read(game, "tileInfo", [sector, i])));
          infos.forEach((inf, k) => { const t = tiles[scannedIdx[k]]; const until = Number(inf.exclusiveUntil); t.ex = until >= Number(cur) ? until - Number(cur) + 1 : 0; t.mine = !!account && inf.scanner.toLowerCase() === account.toLowerCase(); });
          mapSector = Number(sector); mapStamp = Date.now();
        }
      }
      // who is on which tile this Orbit
      let mine = [];
      if (account) {
        const u = await Promise.all([pub.getBalance({ address: account }), read(cosm, "balanceOf", [account]), read(game, "pendingRewards", [account, 200n]), read(game, "positionsOf", [cur, account]), read(refinery, "accounts", [account]), read(refinery, "pendingHype", [account])]);
        const [bal, cb, pend, pos, acc, py] = u;
        mine = pos.map((p) => ({ i: Number(p.tile), a: num(p.amount) }));
        if (mine.length) myPos.set(cur, mine);
        Object.assign(S, { hype: num(bal), cosm: num(cb), cH: num(pend[0]), cC: num(pend[1]), staked: num(acc[0]), yld: num(py), pend: num(acc[3]), canWithdraw: acc[3] > 0n && Number(acc[4]) * 1000 <= Date.now() });
        const sc = scansNow.find((x) => x.who.toLowerCase() === account.toLowerCase()); S.scan = sc ? Number(sc.tile) : -1;
      }
      const deps = [];
      ids.forEach((id, k) => {
        const t = Number(id), mineHere = mine.find((m) => m.i === t);
        const others = Number(miners[k]) - (mineHere ? 1 : 0), rest = num(totals[k]) - (mineHere ? mineHere.a : 0);
        for (let j = 0; j < others; j++) deps.push({ i: t, who: "m" + j, a: rest / Math.max(1, others) });
        if (mineHere) deps.push({ i: t, who: "you", a: mineHere.a });
      });
      Object.assign(S, {
        deps, orbit: Number(cur), len: Number(orbitLength), neb: num(neb),
        totalSupply: snap && snap.totalSupply ? num(BigInt(snap.totalSupply)) : (S.totalSupply || 1e9),
        rev: snap && typeof snap.protocolRevenueHype === "number" ? snap.protocolRevenueHype : (S.rev || 0),
        vault: num(vaultBal), burn: num(burned), totalLocked: num(locked),
        bought: num(bought), hypeSpent: num(spent), rate: Number(rate), scanPrice: num(scanPrice),
      });
      api.endsAt = Number(genesis) + Number(cur) * Number(orbitLength);

      // an Orbit we were in has settled: report it
      for (const [o, ps] of [...myPos.entries()]) {
        if (o >= next) continue;
        C.setResults(ps.map((p) => { const t = tiles[p.i]; return [`${p.i % G},${Math.floor(p.i / G)} · ${t.s === 3 ? "Collapsed" : C.NAMES[t.g]}`, `${C.fmt(p.a)} HYPE in · ×${t.s === 3 ? 0 : C.MULT[t.g]}`]; }), Number(o));
        C.toast(`Orbit #${o} settled. Rewards are in your Cargo hold.`); myPos.delete(o);
      }
      lastNext = next;
      if (cur !== lastOrbit) { if (lastOrbit) C.onNewOrbit(); lastOrbit = cur; }
    } catch (e) { console.warn("poll", e); }
  }

  // ---------------- stats from the comms server
  async function stats() {
    if (!cfg.commsUrl) return;
    try {
      const [o, m] = await Promise.all([fetch(new URL(cfg.commsUrl, location.href).href.replace(/\/$/, "") + "/stats/orbits").then((r) => r.json()), fetch(new URL(cfg.commsUrl, location.href).href.replace(/\/$/, "") + "/stats/miners").then((r) => r.json())]);
      S.stats = { orbits: o.orbits || [], miners: m.miners || [] };
    } catch { /* stats are optional */ }
  }

  // ---------------- Comms (single wallet session — no double login)
  if (cfg.commsUrl) api.comms = makeComms();
  function makeComms() {
    const base = new URL(cfg.commsUrl, location.href).href.replace(/\/$/, "");
    let list = [], ws = null, backoff = 1000;
    let session = null; try { session = JSON.parse(sessionStorage.getItem("cosmine-comms") || "null"); } catch { session = null; }
    const map = (m) => (m.sys ? { sys: true, txt: m.text, col: "#ff4d2e", t: m.t } : { name: C.short(m.addr), addr: m.addr, text: m.text, t: m.t, sig: 1 });
    const dedup = (arr) => {
      const seen = new Set(), out = [];
      for (const m of arr) {
        if (!m) continue;
        const key = m.id || `${m.t}:${m.addr || ""}:${m.text || ""}`;
        if (seen.has(key)) continue;
        seen.add(key); out.push(m);
      }
      return out.slice(-150);
    };
    const push = (arr, fresh) => { list = dedup(arr); C.setMsgs(list.map(map), fresh); };
    async function history() { try { const r = await fetch(base + "/messages?limit=120"); push((await r.json()).messages || []); } catch { /* retry via ws */ } }
    function open() {
      try { ws = new WebSocket(base.replace(/^http/, "ws") + "/ws"); } catch { return setTimeout(open, backoff *= 2); }
      ws.onopen = () => { backoff = 1000; document.getElementById("chState").textContent = "Sector channel · live"; };
      ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.type === "history") push(d.messages); else if (d.type === "msg") push([...list, d.msg], true); };
      ws.onclose = () => { document.getElementById("chState").textContent = "Reconnecting…"; setTimeout(open, Math.min(30000, backoff *= 2)); };
    }
    const c = {
      get session() { return session; },
      dropSession() { session = null; try { sessionStorage.removeItem("cosmine-comms"); } catch {} C.renderId(); },
      async syncWallet(addr) {
        const target = addr || account;
        if (!target) return false;
        if (session && session.address && session.address.toLowerCase() === target.toLowerCase() && session.token) return true;
        try {
          const r = await fetch(base + "/auth/connect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: target }) });
          const j = await r.json(); if (!r.ok) return false;
          session = { token: j.token, address: j.address };
          try { sessionStorage.setItem("cosmine-comms", JSON.stringify(session)); } catch {}
          C.renderId();
          return true;
        } catch { return false; }
      },
      async send(text) {
        if (!account && !(await connect())) return false;
        if (!(await c.syncWallet(account))) { C.toast("Could not connect to Comms. Try again."); return false; }
        const post = () => fetch(base + "/messages", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + session.token }, body: JSON.stringify({ text }) });
        let r = await post();
        if (r.status === 401) {
          c.dropSession();
          if (!(await c.syncWallet(account))) return false;
          r = await post();
        }
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { C.toast(j.error || "Message not sent"); return false; }
        if (j.msg) push([...list, j.msg], true);
        return true;
      },
    };
    history(); open();
    return c;
  }

  C.setCH(api);
  await poll(true); C.ui(); C.render(); stats().then(() => C.render());
  setInterval(() => poll(false), 5000);
  setInterval(stats, 15000);
  // reconnect silently if the wallet already authorised this site
  try { const p = window.ethereum; const accs = p ? await p.request({ method: "eth_accounts" }) : []; if (accs.length) connect(); } catch {}
}
boot();

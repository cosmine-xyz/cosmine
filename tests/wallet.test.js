import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { ensureElysium, readWallet, walletError, ELYSIUM } from "../app/wallet.js";

const address = "0x1111111111111111111111111111111111111111";
function mockWallet(options = {}) {
  const provider = new EventEmitter();
  provider.chainId = options.chainId ?? "0x1";
  provider.accounts = [address];
  provider.calls = [];
  let added = false;
  provider.request = async ({ method, params }) => {
    provider.calls.push({ method, params });
    if (method === "eth_chainId") return provider.chainId;
    if (method === "eth_requestAccounts" || method === "eth_accounts") {
      if (options.rejectAccounts) throw { code: 4001 };
      return provider.accounts;
    }
    if (method === "eth_getBalance") {
      if (options.balanceFailure) throw new Error("RPC unavailable");
      return "0xde0b6b3a7640000";
    }
    if (method === "wallet_switchEthereumChain") {
      if (options.rejectSwitch) throw { code: 4001 };
      if (options.missing && !added) throw { code: 4902 };
      if (!options.ignoreSwitch) provider.chainId = params[0].chainId;
      return null;
    }
    if (method === "wallet_addEthereumChain") { added = true; return null; }
    throw new Error("Unexpected wallet method: " + method);
  };
  return provider;
}

test("official Elysium mainnet parameters are used", () => {
  assert.equal(ELYSIUM.chainId, 99901);
  assert.equal(ELYSIUM.rpcUrl, "https://rpc.elysium.kinetiq.xyz");
});
test("already on Elysium: no network switch or signature is requested", async () => {
  const p = mockWallet({ chainId: "0x1863d" });
  const state = await readWallet(p);
  assert.equal(state.chainId, 99901);
  assert.equal(BigInt(state.balance), 10n ** 18n);
  assert.deepEqual(p.calls.map(c => c.method), ["eth_requestAccounts", "eth_chainId", "eth_chainId", "eth_getBalance", "eth_chainId"]);
});
test("wrong chain switches to Elysium and verifies the actual result", async () => {
  const p = mockWallet();
  assert.equal(await ensureElysium(p), 99901);
  assert.equal(p.chainId, "0x1863d");
});
test("missing network is added with HYPE metadata and explicitly selected", async () => {
  const p = mockWallet({ missing: true });
  assert.equal(await ensureElysium(p), 99901);
  const metadata = p.calls.find(c => c.method === "wallet_addEthereumChain").params[0];
  assert.equal(metadata.chainId, "0x1863d");
  assert.equal(metadata.nativeCurrency.symbol, "HYPE");
  assert.deepEqual(metadata.rpcUrls, [ELYSIUM.rpcUrl]);
  assert.equal(p.calls.filter(c => c.method === "wallet_switchEthereumChain").length, 2);
});
test("a rejected network switch never reports successful connection", async () => {
  await assert.rejects(readWallet(mockWallet({ rejectSwitch: true })), e => e.code === 4001);
});
test("a wallet that silently ignores switching is rejected", async () => {
  await assert.rejects(readWallet(mockWallet({ ignoreSwitch: true })), /Wrong network/);
});
test("rejected account permissions and empty accounts are rejected", async () => {
  await assert.rejects(readWallet(mockWallet({ rejectAccounts: true })), e => e.code === 4001);
  const p = mockWallet(); p.accounts = [];
  await assert.rejects(readWallet(p), /No wallet account/);
});
test("RPC read failure cannot produce a fake balance", async () => {
  await assert.rejects(readWallet(mockWallet({ balanceFailure: true })), /RPC unavailable/);
});
test("unsupported networks fail before a switch request", async () => {
  const p = mockWallet();
  await assert.rejects(ensureElysium(p, { chainId: 1338 }), /Unsupported/);
  assert.equal(p.calls.length, 0);
});
test("rejection and pending requests have clear English messages", () => {
  assert.match(walletError({ code: 4001 }), /rejected/);
  assert.match(walletError({ code: -32002 }), /pending/);
});
test("demo UI clears wallet state on wrong-chain, account and disconnect events", async () => {
  const p = mockWallet();
  const buttons = { wallet: { disabled: false, title: "", setAttribute() {}, removeAttribute() {} } };
  const state = { addr: null };
  const C = {
    S: state, setWalletLabel(text) { buttons.wallet.textContent = text; },
    short: a => a.slice(0, 6) + "…" + a.slice(-4), renderId() {}, toast() {},
  };
  globalThis.window = new EventTarget();
  globalThis.window.ethereum = p;
  globalThis.window.__cos = C;
  globalThis.document = { getElementById: id => buttons[id] };
  try {
    await import("../app/wallet.js?demo-test");
    assert.equal(await window.__cosWallet.connect(), true);
    assert.equal(state.addr, address);
    assert.equal(state.walletChainId, 99901);
    assert.match(buttons.wallet.textContent, /Elysium/);
    p.chainId = "0x1";
    p.emit("chainChanged", "0x1");
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(state.addr, null);
    assert.equal(state.walletBalance, null);
    assert.equal(buttons.wallet.textContent, "Switch to Elysium");
    assert.equal(await window.__cosWallet.connect(), true);
    assert.equal(p.listenerCount("chainChanged"), 1);
    p.accounts = ["0x2222222222222222222222222222222222222222"];
    p.emit("accountsChanged", p.accounts);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(state.addr, p.accounts[0]);
    p.emit("disconnect");
    assert.equal(state.addr, null);
    assert.equal(buttons.wallet.textContent, "Connect wallet");
    assert(!p.calls.some(c => /sign|sendTransaction/i.test(c.method)));
  } finally { delete globalThis.window; delete globalThis.document; }
});

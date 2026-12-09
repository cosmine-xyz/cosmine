// Public network information only. Connecting never requests a signature or transaction.
export const ELYSIUM = Object.freeze({
  chainId: 99901,
  chainName: "Elysium",
  rpcUrl: "https://rpc.elysium.kinetiq.xyz",
  explorer: "https://elysium.kinetiq.xyz/explorer",
});

export function walletError(error) {
  const code = Number(error?.code ?? error?.cause?.code);
  if (code === 4001) return "You rejected the request in your wallet.";
  if (code === -32002) return "A wallet request is already pending. Open your wallet to continue.";
  if (code === 4900 || code === 4901) return "Your wallet is offline. Reconnect it and try again.";
  return String(error?.shortMessage || error?.message || "Wallet connection failed.").split("\n")[0].slice(0, 180);
}

export async function ensureElysium(provider, network = ELYSIUM) {
  const target = Number(network.chainId);
  if (![99901, 99801].includes(target)) throw new Error("Unsupported Elysium chain ID.");
  const chainId = "0x" + target.toString(16);
  if (Number(await provider.request({ method: "eth_chainId" })) !== target) {
    try {
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
    } catch (error) {
      const code = Number(error?.code ?? error?.data?.originalError?.code ?? error?.cause?.code);
      if (code !== 4902) throw error;
      const metadata = {
        chainId,
        chainName: network.chainName,
        nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
        rpcUrls: [network.rpcUrl],
      };
      if (network.explorer) metadata.blockExplorerUrls = [network.explorer];
      await provider.request({ method: "wallet_addEthereumChain", params: [metadata] });
      // Some wallets add a chain without selecting it.
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
    }
  }
  if (Number(await provider.request({ method: "eth_chainId" })) !== target) {
    throw new Error(`Wrong network. Switch your wallet to ${network.chainName} (${target}).`);
  }
  return target;
}

export async function readWallet(provider, network = ELYSIUM, requestAccess = true) {
  const accounts = await provider.request({ method: requestAccess ? "eth_requestAccounts" : "eth_accounts" });
  if (!/^0x[0-9a-f]{40}$/i.test(accounts?.[0] || "")) throw new Error("No wallet account is connected.");
  const chainId = await ensureElysium(provider, network);
  const balance = await provider.request({ method: "eth_getBalance", params: [accounts[0], "latest"] });
  if (!/^0x[0-9a-f]+$/i.test(balance || "")) throw new Error("Could not read your HYPE balance from Elysium.");
  // Verify again in case the user switched networks while the balance was loading.
  if (Number(await provider.request({ method: "eth_chainId" })) !== chainId) {
    throw new Error("Network changed while connecting. Connect to Elysium again.");
  }
  return { address: accounts[0], chainId, balance };
}

const found = new Map();
if (typeof window !== "undefined") {
  window.addEventListener("eip6963:announceProvider", (event) => {
    const detail = event.detail;
    if (detail?.info?.uuid && typeof detail.provider?.request === "function") found.set(detail.info.uuid, detail);
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

export async function chooseWallet() {
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  await new Promise((resolve) => setTimeout(resolve, 150));
  const wallets = [...found.values()];
  if (wallets.length <= 1) {
    const provider = wallets[0]?.provider || window.ethereum;
    if (!provider) throw new Error("No wallet detected. Open this preview in a new tab with MetaMask or Rabby enabled, or in your mobile wallet browser.");
    return provider;
  }
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "Choose a wallet");
    dialog.style.cssText = "width:min(360px,90vw);max-height:80vh;border-radius:12px;padding:24px;background:var(--bg,#f4f4ef);color:var(--ink,#111);border:1px solid var(--line,#999)";
    const heading = document.createElement("h3");
    heading.textContent = "Choose a wallet";
    dialog.append(heading);
    for (const wallet of wallets) {
      const button = document.createElement("button");
      button.className = "pill";
      button.style.cssText = "display:block;width:100%;min-height:44px;margin:8px 0";
      button.textContent = wallet.info.name || "Wallet";
      button.onclick = () => { dialog.close(); dialog.remove(); resolve(wallet.provider); };
      dialog.append(button);
    }
    const cancel = document.createElement("button");
    cancel.className = "pill";
    cancel.textContent = "Cancel";
    cancel.onclick = () => dialog.close();
    dialog.append(cancel);
    dialog.addEventListener("close", () => { dialog.remove(); resolve(null); }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}

// Demo and live contracts use the same network verification, but keep their balances separate.
if (typeof window !== "undefined") {
  const C = window.__cos;
  let provider = null, busy = false, generation = 0;
  let unbind = () => {};
  const button = () => document.getElementById("wallet");
  function reset(label = "Connect wallet") {
    generation++;
    C.S.addr = null;
    C.S.sig = null;
    C.S.sigMsg = null;
    C.S.walletChainId = null;
    C.S.walletBalance = null;
    C.setWalletLabel(label);
    button().title = "Elysium · Chain ID 99901";
    C.renderId();
  }
  async function sync() {
    const stamp = ++generation;
    try {
      const accounts = await provider.request({ method: "eth_accounts" });
      const chainId = Number(await provider.request({ method: "eth_chainId" }));
      if (stamp !== generation) return;
      if (!accounts?.length) return reset();
      if (chainId !== ELYSIUM.chainId) {
        reset("Switch to Elysium");
        return C.toast("Wrong network. Connect again to switch to Elysium (99901).");
      }
      const state = await readWallet(provider, ELYSIUM, false);
      if (stamp !== generation) return;
      C.S.addr = state.address.toLowerCase();
      C.S.walletChainId = state.chainId;
      C.S.walletBalance = state.balance;
      C.setWalletLabel(C.short(state.address) + " · Elysium");
      button().title = `Elysium · Chain ID 99901 · ${Number(BigInt(state.balance)) / 1e18} HYPE (wallet balance). Game balances remain simulated in demo mode.`;
      C.renderId();
    } catch (error) { if (stamp === generation) { reset(); C.toast(walletError(error)); } }
  }
  window.__cosWallet = {
    async connect() {
      if (busy) return false;
      busy = true;
      button().disabled = true;
      button().setAttribute("aria-busy", "true");
      try {
        const selected = await chooseWallet();
        if (!selected) return false;
        unbind();
        reset();
        provider = selected;
        await readWallet(provider);
        const changed = () => { C.S.sig = null; C.S.sigMsg = null; sync(); };
        const disconnected = () => reset();
        provider.on?.("accountsChanged", changed);
        provider.on?.("chainChanged", changed);
        provider.on?.("disconnect", disconnected);
        unbind = () => {
          provider.removeListener?.("accountsChanged", changed);
          provider.removeListener?.("chainChanged", changed);
          provider.removeListener?.("disconnect", disconnected);
        };
        await sync();
        if (!C.S.addr) return false;
        C.toast("Connected to Elysium (99901). Game is in demo mode; wallet funds are not used.");
        return true;
      } catch (error) { reset(); C.toast(walletError(error)); return false; }
      finally { busy = false; button().disabled = false; button().removeAttribute("aria-busy"); }
    },
  };
}

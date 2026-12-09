export const PAGES = Object.freeze({
  "/": {
    title: "Cosmine | On-Chain Asteroid Mining on Elysium",
    description: "Mine the asteroid belt on Elysium with HYPE. Read the 32 by 32 sector map, drill beside rich ore veins in 60-second Orbits, earn COSM, and stake in the Refinery.",
  },
  "/belt": {
    title: "The Belt | Live Cosmine Asteroid Mining Map",
    description: "Mine the live Cosmine Belt on Elysium. Read the 32 by 32 asteroid map, compare ore grades, deploy HYPE in 60-second Orbits, and claim COSM mining rewards.",
  },
  "/observatory": {
    title: "Observatory | Cosmine Mining and Orbit Statistics",
    description: "Track live Cosmine Observatory metrics on Elysium: mining Orbits, sector discoveries, active miners, Nebula Pot growth, Reward Vault balance, and COSM supply.",
  },
  "/refinery": {
    title: "Refinery | Lock COSM for HYPE Yield on Cosmine",
    description: "Lock COSM in the Cosmine Refinery on Elysium to earn a 1% share of all HYPE deployed in mining Drills, with anytime claiming and a 3-day release cooldown.",
  },
  "/cosm": {
    title: "COSM Token | Cosmine Rewards, Supply and Buybacks",
    description: "Explore COSM, the fixed-supply token for Cosmine asteroid mining on Elysium. Track live Reward Vault emissions, Scan burns, buybacks, and contract addresses.",
  },
  "/scan": {
    title: "Scan | Live Cosmine On-Chain Transactions on Elysium",
    description: "Watch live Cosmine smart contract transactions on Elysium Mainnet in real time: drills, Orbit settlements, claims, Refinery locks, and verified block links.",
  },
  "/docs": {
    title: "Cosmine Docs | Elysium Mining, Wallets and Game Rules",
    description: "Read the Cosmine guide to Elysium wallets, HYPE, COSM, asteroid grades, Orbits, scanning, the Refinery, fees, randomness, and the risks of on-chain mining.",
  },
});

export function pageFor(pathname) {
  return PAGES[pathname] || PAGES["/"];
}

export function structuredData(pathname, siteUrl = "") {
  const page = pageFor(pathname);
  const organization = { "@type": "Organization", name: "Cosmine", sameAs: ["https://x.com/cosmine_xyz"] };
  const website = { "@type": "WebSite", name: "Cosmine", inLanguage: "en", description: PAGES["/"].description };
  const application = {
    "@type": "WebApplication", name: "Cosmine",
    applicationCategory: "GameApplication", operatingSystem: "Web browser",
    inLanguage: "en", description: page.description,
    browserRequirements: "A JavaScript-enabled browser with WebGL support. A compatible EVM wallet is required for wallet connection.",
  };
  if (siteUrl) {
    organization.url = website.url = siteUrl + "/";
    organization.logo = siteUrl + "/assets/icon-512.png";
    application.url = siteUrl + pathname;
    application.image = siteUrl + "/assets/cosmine-social.jpg";
  }
  return { "@context": "https://schema.org", "@graph": [organization, website, application] };
}

export function updateMetadata(pathname) {
  if (typeof document === "undefined") return;
  const page = pageFor(pathname);
  const siteUrl = document.documentElement.dataset.siteUrl || "";
  document.title = page.title;
  for (const [selector, value] of [
    ['meta[name="description"]', page.description],
    ['meta[property="og:title"]', page.title],
    ['meta[property="og:description"]', page.description],
    ['meta[name="twitter:title"]', page.title],
    ['meta[name="twitter:description"]', page.description],
  ]) document.querySelector(selector)?.setAttribute("content", value);
  if (siteUrl) {
    document.querySelector('link[rel="canonical"]')?.setAttribute("href", siteUrl + pathname);
    document.querySelector('meta[property="og:url"]')?.setAttribute("content", siteUrl + pathname);
  }
  const schema = document.getElementById("cosmine-schema");
  if (schema) schema.textContent = JSON.stringify(structuredData(pathname, siteUrl));
}

if (typeof window !== "undefined") window.__cosSeo = { updateMetadata };

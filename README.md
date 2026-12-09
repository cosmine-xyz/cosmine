# Cosmine

**Cosmine** is an on-chain asteroid mining protocol built on **Elysium Mainnet (Chain ID `99901`)**.

Miners deploy native **HYPE** onto a shared 32×32 asteroid sector grid in 60-second **Orbits**, uncover correlated mineral veins (Rock, Iron, Cobalt, Platinum, Void) resolved via a bonded commit-reveal hash-chain randomness beacon, earn **HYPE** and **COSM** emissions, and stake **COSM** in the **Refinery** to earn real HYPE protocol revenue.

- **Website:** https://cosmine.xyz
- **Documentation:** https://cosmine.xyz/docs
- **X (Twitter):** https://x.com/cosmine_xyz
- **Network:** Elysium Mainnet (Chain ID `99901`, Native Currency: `HYPE`)

---

## Architecture

```text
cosmine/
├── app/                     # Web application (The Belt, Observatory, Refinery, COSM, Docs, Comms)
│   ├── index.html           # Application shell and client UI
│   ├── chain.js             # Live Elysium RPC/WebSocket integration, wallet actions & Comms client
│   ├── wallet.js            # EIP-6963 & injected wallet discovery, network switching & verification
│   ├── abi.js               # Contract ABIs exported from Solidity builds
│   ├── seo.js               # Route metadata and structured data definitions
│   └── assets/              # Brand marks, icons, and social cards
├── server/                  # Unified Node.js server
│   ├── index.js             # Static web server, server-rendered SEO, cached RPC state API & WebSocket Comms
│   ├── keeper.js            # Automated Orbit close/reveal/settlement & buyback keeper
│   ├── chain.js             # Hash-chain preimage storage helper
│   ├── chain-init.js        # Hash-chain generator for RandomBeacon operator setup
│   └── seo.js               # Canonical URL, robots.txt, and sitemap.xml helpers
├── contracts/               # Solidity smart contracts (Hardhat)
│   ├── contracts/
│   │   ├── CosmineGame.sol      # Core 32×32 asteroid mining, Orbits, Nebula Pot, payouts & scanning
│   │   ├── CosmRefinery.sol     # COSM staking vault with 1% HYPE protocol fee distribution
│   │   ├── RewardVault.sol      # Controlled COSM emission distributor
│   │   ├── RandomBeacon.sol     # Bonded commit-reveal hash-chain randomness oracle
│   │   └── BuybackEngine.sol    # Automated COSM buyback & burn engine
│   ├── scripts/             # Reproducible deployment, operator setup & funding scripts
│   ├── test/                # Hardhat unit & gas benchmark tests
│   └── deployments/         # Public on-chain deployment registries (elysium.json)
├── tests/                   # Automated web, SEO, and wallet state tests
├── docs/                    # Operational and SEO documentation
└── .github/workflows/       # Continuous integration checks
```

---

## Live Elysium Mainnet Contracts

All core contracts are deployed and live on **Elysium Mainnet** (`Chain ID: 99901`):

| Contract | Address | Explorer |
| :--- | :--- | :--- |
| **COSM Token** | `0x6194F38E3bc208f8ce3327E0bc0ec66Ef6EDA821` | [View on Explorer](https://elysium.kinetiq.xyz/explorer/address/0x6194F38E3bc208f8ce3327E0bc0ec66Ef6EDA821) |
| **CosmineGame** | `0x6A6c42bA4f4F1E24a82A102eCDA3Bed00E2A0623` | [View on Explorer](https://elysium.kinetiq.xyz/explorer/address/0x6A6c42bA4f4F1E24a82A102eCDA3Bed00E2A0623) |
| **RewardVault** | `0x23cFceB758D8AcE93146DB4ED286F2465eb24619` | [View on Explorer](https://elysium.kinetiq.xyz/explorer/address/0x23cFceB758D8AcE93146DB4ED286F2465eb24619) |
| **CosmRefinery** | `0x7832C7b68B836880Ba1a8528E547BbBAD662c9a5` | [View on Explorer](https://elysium.kinetiq.xyz/explorer/address/0x7832C7b68B836880Ba1a8528E547BbBAD662c9a5) |
| **RandomBeacon** | `0xE7519Bd88Dea5689Dd22B8BE0850c259549447Af` | [View on Explorer](https://elysium.kinetiq.xyz/explorer/address/0xE7519Bd88Dea5689Dd22B8BE0850c259549447Af) |
| **BuybackEngine** | `0xfbFcB5bF38F562900fdD541cF00373F0e0a64Da8` | [View on Explorer](https://elysium.kinetiq.xyz/explorer/address/0xfbFcB5bF38F562900fdD541cF00373F0e0a64Da8) |

Deployment metadata is recorded in `contracts/deployments/elysium.json`.

---

## Protocol Economics

Every **HYPE** deployed during an Orbit is split deterministically on-chain:

- **97.0%** — Returned directly to winning miners in the Orbit (or rolled into the **Nebula Pot** if all drilled tiles collapse to Void)
- **1.5%** — Routed to **BuybackEngine** for COSM buyback and burn
- **1.0%** — Streamed to **CosmRefinery** COSM stakers in native HYPE
- **0.5%** — Sent to the protocol treasury

In addition, **RewardVault** (funded with 50,000,000 COSM — 5% of total supply) distributes COSM emissions each Orbit: 90% to active miners proportional to HYPE deployed and 10% to the Nebula Pot.

---

## Quick Start

### Prerequisites

- **Node.js** `>= 20.0.0`
- **npm** or **pnpm**

### 1. Run the Web Application & Server

```bash
npm install
cp .env.example .env
# Edit .env with your Elysium RPC URL and configuration
npm start
```

The server listens on `PORT` (default `3000`), serves all public routes (`/`, `/belt`, `/observatory`, `/refinery`, `/cosm`, `/docs`), exposes cached on-chain state endpoints (`/api/stats/state`, `/api/stats/orbits`, `/api/stats/miners`), and runs the WebSocket Comms channel (`/api/ws`).

When `RUN_KEEPER=1` is set alongside `KEEPER_PRIVATE_KEY` and a local hash-chain file (`data/chain.json`), the server also runs the automated Orbit keeper in-process.

### 2. Run Application Tests

```bash
npm run check
```

### 3. Compile & Test Smart Contracts

```bash
cd contracts
npm install
npx hardhat compile
npx hardhat test
```

### 4. Generate a RandomBeacon Hash Chain (Operators)

```bash
npm run chain:init
```

> **Security notice:** `data/chain.json` holds the operator's secret hash-chain preimages. It is excluded via `.gitignore` and must **never** be committed to version control.

---

## Security

See [SECURITY.md](SECURITY.md) for the randomness model, operational separation of keys, and responsible disclosure instructions.

---

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

---

## License

This project is licensed under the [MIT License](LICENSE).

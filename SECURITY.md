# Security Policy

## Scope

This policy covers:
- All Solidity smart contracts under `contracts/contracts/`
- Automated settlement and randomness keeper logic under `server/keeper.js`
- Web server, session handling, and Comms endpoints under `server/index.js`
- Client wallet connection and transaction signing logic under `app/wallet.js` and `app/chain.js`

## Randomness & Key Separation

- **RandomBeacon** uses a bonded commit-reveal hash chain. The operator commits the chain anchor on-chain and reveals preimages in reverse order as each Orbit closes.
- **No secrets in source control:** `DEPLOYER_PRIVATE_KEY`, `KEEPER_PRIVATE_KEY`, `SESSION_SECRET`, and `data/chain.json` are strictly runtime secrets and must never be committed to Git.
- **Browser safety:** No private keys or server secrets are ever exposed to client-side JavaScript or API responses.

## Reporting a Vulnerability

If you discover a security vulnerability in Cosmine smart contracts or infrastructure:

1. **Do not** open a public GitHub issue or disclose exploit details publicly.
2. Report the finding privately via GitHub Security Advisories on this repository or reach out to the core team via official channels listed on https://cosmine.xyz.
3. Include a clear description of the issue, affected files/contracts, reproduction steps, and potential impact.

We will acknowledge reports promptly and coordinate disclosure once a fix or mitigation is in place.

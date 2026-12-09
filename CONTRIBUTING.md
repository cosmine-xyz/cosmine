# Contributing to Cosmine

Thank you for your interest in contributing to **Cosmine**. All code, documentation, and issue discussions in this repository are maintained in English.

## Development Workflow

1. Fork the repository and create a topic branch from `main`.
2. Install dependencies:
   ```bash
   npm install
   cd contracts && npm install && cd ..
   ```
3. Make focused, well-scoped changes.
4. Run all verification checks before opening a pull request:
   ```bash
   npm run check
   npm run contracts:compile
   npm run contracts:test
   ```

## Guidelines

- **No secrets or runtime state:** Never commit `.env`, private keys, `data/chain.json`, or `data/messages.jsonl`.
- **Smart contract safety:** Changes under `contracts/` must include corresponding Hardhat unit tests and pass gas benchmarks without regressions.
- **UI & wallet safety:** Wallet connection and network switching flows must verify actual wallet responses rather than assuming success.
- **Clean commits:** Use clear, descriptive commit messages explaining *why* a change was made.

## Pull Requests

When submitting a pull request, include:
- A concise summary of the problem and solution.
- Test output confirming `npm run check` and (if applicable) `npm run contracts:test` pass.
- Screenshots for visual UI changes.

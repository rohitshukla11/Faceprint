# Faceprint

Creators license their face for AI ads on their own terms and get paid per
render. Consent is recorded on-chain on Celo and can be revoked at any time.

Faceprint is the Celo build of Likeness, which exists on other chains; this
repo is new code written from 5 Dec 2026.

There is one user account type: the same wallet can license its own face
(creator) and run a brand agent with an Altana wallet (brand). See
[docs/ACCOUNTS.md](docs/ACCOUNTS.md).

> Status: scaffold. Contract + attribution helper implemented; service, agent
> and web are stubs.

## Layout

| Path | What |
| --- | --- |
| `contracts/` | Foundry project: `FaceprintRegistry.sol` (licences, revoke, settle, receipts) |
| `packages/chain/` | Shared viem clients, chain config, `tagged.ts` (the only way to send a tx) |
| `service/` | Render service (stub): x402 seller, Self Agent ID verifier |
| `agent/` | Brand agent (stub): Altana session-key wallet, x402 buyer |
| `web/` | Next.js app (placeholder): creator dashboard, Verify page |
| `docs/` | `ACCOUNTS.md`, `ALTANA-SPIKE.md`, `REFERENCE.md`, `RESEARCH.md`, `HACKATHON.md` |

## Chains

- Celo mainnet — chain id `42220`
- Celo Sepolia — chain id `11142220`

## Develop

```bash
pnpm install
cp .env.example .env   # fill locally; never commit
pnpm test              # tag guard + TS unit tests + forge tests
```

Every transaction goes through `packages/chain/src/tagged.ts`, which appends
the ERC-8021 attribution suffix and refuses to send if `ATTRIBUTION_CODE` is
unset. The one exception is Altana smart-wallet intents. They go through
`packages/chain/src/altana.ts`, which hands the same code to Altana as its
`appCode` (tag `altana,<code>`), so they are not tagged twice. Both are
checked on-chain with `verifyTx`. `scripts/check-tags.sh` fails the build if
any other file sends a transaction or imports the Altana SDK. No
`forge --broadcast`: deploys use the same tagged sender.

Payment amounts are always token atomic units. The payment token is USDC on
Celo Sepolia and USDT on Celo mainnet (`packages/chain/src/networks.ts`).

## Third-party licences

- `@selfxyz/agent-sdk` (Self Agent ID) is licensed **BUSL-1.1**. Faceprint
  uses it only as an npm dependency. No Self source is vendored or copied
  into this repo.
- Other dependencies (viem, `@celo/attribution-tags`, OpenZeppelin,
  forge-std, `@altananetwork/sdk`) are MIT or Apache-2.0.

Test faces are synthetic only.

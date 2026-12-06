# Faceprint

Creators license their face for AI ads on their own terms and get paid per
render. Consent is recorded on-chain on Celo and can be revoked at any time.

Faceprint is the Celo build of Likeness, which exists on other chains; this
repo is new code written from 5 Dec 2026.

**Live on Celo mainnet:** https://faceprint.onrender.com. The website and the
render service share one origin, and agents call
`https://faceprint.onrender.com/api/render`
([docs/HOSTING.md](docs/HOSTING.md)).

There is one user account type: the same wallet can license its own face
(creator) and run a brand agent with an Altana wallet (brand). See
[docs/ACCOUNTS.md](docs/ACCOUNTS.md).

> Status: contract (registry v2) on Celo Sepolia; render service, brand agent
> CLI, dashboard and Sepolia demo implemented (synthetic faces only). On Celo
> mainnet: FaceprintRegistry `0xdd89ee7a92155fcde9a28b10f592f046ed1b4773`,
> faceprint-service is ERC-8004 agent #10302, and one real image was paid with
> x402 `exact` and settled to the creator. The brand agent (ERC-8004 #10303, Self
> #269) also paid for one image from an Altana session (0.05 USDT/day cap):
> the over-cap video was blocked, and the session was revoked. Both mainnet
> renders are self-paid ([docs/MAINNET-EVIDENCE.md](docs/MAINNET-EVIDENCE.md)).
> Hosted on Render since 7 Dec 2026. Agent #10302's ERC-8004 record lists the
> API endpoint `https://faceprint.onrender.com/api`
> ([setAgentURI](https://celo.blockscout.com/tx/0xc724c29435b27fe4d2414fe036f2e473480ecb37fcd4cb42a521af01d47ecc9c)). The public site renders real images under a
> $1-a-day cap; video is off. On 7 Dec, one image was paid through the live API
> with x402 `exact`: receipt #3, also self-paid. The featured creator is licence #1,
> the account holder's own face, with their signed consent.

## Layout

| Path | What |
| --- | --- |
| `contracts/` | Foundry project: `FaceprintRegistry.sol` (licences, revoke, settle, receipts) |
| `packages/chain/` | Shared viem clients, chain config, `tagged.ts` (the only way to send a tx) |
| `service/` | Render service: Self Agent ID check, per-human quota, licence terms + do-not list, x402 v2 (`exact` + `faceprint-escrow`), mock renderer ([docs/SERVICE.md](docs/SERVICE.md)) |
| `agent/` | Brand agent CLI: `render --as brand\|anon`; Self-signed requests, escrow paid from the account's Altana wallet with a session key |
| `web/` | Dashboard (Next.js + wagmi): one login, Creator and Brand tabs, Verify page, Playwright tests ([docs/DASHBOARD.md](docs/DASHBOARD.md)) |
| `scripts/` | `demo-sepolia.ts` (end-to-end demo), `check-tags.sh` |
| `docs/` | `ACCOUNTS.md`, `SERVICE.md`, `ALTANA-SPIKE.md`, `REFERENCE.md`, `RESEARCH.md`, `HACKATHON.md` |

## The brand agent is a managed agent

The brand agent runs on the Faceprint service as a managed agent: its keys
sit on the service (sealed at rest). It can only spend inside the Altana
session its owner grants from their own wallet: the allowlist is fixed to
`USDC.approve` + `FaceprintRegistry.pay`, with a daily cap and an expiry,
enforced on-chain by the owner's Altana account. The owner can revoke that
session at any time from the dashboard, without the service. The Altana
admin key never reaches the service: it is created and kept in the owner's
browser, which grants the session to the agent's public session key.

## Standing licences, not per-ad approval

Likeness on NEAR (likeness-near) asks the creator to approve each ad: a brand
proposes an image or video, the creator reviews it, and only an approved ad is
licensed. Faceprint uses standing licences instead. The creator signs their
terms once, on-chain: price per image and per video, render cap, formats, expiry
and a do-not list. Any verified agent can then render inside those terms without
waiting for the creator, and anything outside them is refused before payment.
That suits agents that buy renders on their own schedule. The creator keeps
control through the terms, a revoke that takes effect at once (reference photos
and videos are deleted too), and a public receipt for every render.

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

## Known limitations

- **`exact` path: payment before `settleDirect`.** With standard x402 `exact`, the
  Celo facilitator moves the agent's payment to the service before the service
  calls `FaceprintRegistry.settleDirect` to pay the creator. If `settleDirect`
  fails (for example, the licence is revoked in between), the agent has paid
  and the creator is not paid automatically. Today the service answers 502
  `settle_failed` with the payment tx; refund or retry is the next step. The
  escrow path (Altana session → `FaceprintRegistry.pay`) does not have this gap:
  a job that is not settled can be refunded to the payer from the registry.
- The Celo facilitator does not add an ERC-8021 tag to its settlement tx; every
  transaction Faceprint sends is tagged.

## What's next

- **Per-render approval mode:** an opt-in licence setting under which each
  render (or video) waits for the creator to approve it before it is settled
  and delivered; the escrow job is refunded if the creator declines.
- Video storage on a private R2 bucket for the hosted service (the code is in place).

## Third-party licences

- `@selfxyz/agent-sdk` (Self Agent ID) is licensed **BUSL-1.1**. Faceprint
  uses it only as an npm dependency. No Self source is vendored or copied
  into this repo.
- Other dependencies (viem, `@celo/attribution-tags`, OpenZeppelin,
  forge-std, `@altananetwork/sdk`) are MIT or Apache-2.0.

Test faces are synthetic only.

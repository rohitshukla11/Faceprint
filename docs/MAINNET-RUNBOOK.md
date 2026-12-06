# Mainnet runbook (Mon 7 Dec 2026)

Nothing here has been sent. Every send below needs your explicit "confirm" first
and runs with `FACEPRINT_MAINNET=confirm`: without it, `tagged.ts` and `altana.ts`
refuse any mainnet transaction.

The only thing that switches network is config: `FACEPRINT_CHAIN=celo`. It picks
the chain, the registry (`deployments/mainnet.json`), the token and the keys file:

- token: **USDT** `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e` (6 decimals);
- keys: `.env.celo.keys`.

This applies to the service, the dashboard, the agent CLI and the chain scripts.

Costs below were measured on Sepolia (gas used per step) and priced at the
mainnet base fee seen on 5 Dec: **200 gwei** (the scripts budget max fee 242.5 gwei).

## 0. Preflight (no sends)

```bash
git pull && pnpm install && pnpm test          # tag guard, forge, chain, service
(cd contracts && forge build)
FACEPRINT_CHAIN=celo pnpm --filter @faceprint/chain deploy:registry                              # dry run
FACEPRINT_CHAIN=celo pnpm --filter @faceprint/chain agents:register -- --only=faceprint-service  # dry run
```

Both dry runs passed on 5 Dec:

| Dry run | CELO at max fee |
| --- | --- |
| deploy + setTokenAllowed + setService | 0.548 |
| faceprint-service ERC-8004 registration | 0.158 |

Platform addresses (`.env.celo.keys`, all four keys present):

| Role | Address |
| --- | --- |
| deployer / registry owner | `0xefE623Bf038d11dA4Ef6AE2dd82107f805580A17` |
| service signer / faceprint-service owner | `0x245CC5c35388842454faf172172b2b4031Aa9A56` |
| anon-bot (no registration needed: it is refused before any 402) | `0x2C376Db0c23f6c70b0b194f2A603161aC8B50c49` |

`MEDIA_ENCRYPTION_KEY` is also present (not a wallet).

## 1. Fund the platform (you, from your own wallet)

| To | CELO | Covers |
| --- | --- | --- |
| deployer `0xefE6…0A17` | **0.7** | deploy 2.12M gas + two setup calls (0.548 at max fee) |
| service `0x245C…9A56` | **0.7** | ERC-8004 register 0.158; registry approve once ~0.015; settle ~0.055 per render; Self cross-link setAgentURI ~0.09 |

USDT for the platform: none. With escrow, the agent's Altana wallet pays the
registry. With `exact`, the facilitator moves the payer's USDT to the service
before `settleDirect` forwards it.

## 2. Deploy the registry and register the service (confirm first)

```bash
FACEPRINT_CHAIN=celo FACEPRINT_MAINNET=confirm pnpm --filter @faceprint/chain deploy:registry -- --send
FACEPRINT_CHAIN=celo FACEPRINT_MAINNET=confirm pnpm --filter @faceprint/chain agents:register -- --only=faceprint-service --send
FACEPRINT_CHAIN=celo pnpm --filter @faceprint/chain verify:tx -- <deployTx> <registerTx>   # status, ERC-8021 tag, events
```

The deploy writes `deployments/mainnet.json`: registry, setup txs, tag check.

## 3. Your mainnet Self scan for faceprint-service (optional)

The session is ready: `.self/faceprint-service.mainnet.session.json`.

| Field | Value |
| --- | --- |
| human | your account `0x6834…10f2` |
| agent key | `0x6B5f…D8c2` |
| valid until | **7 Dec 17:49 UTC** |

```bash
cd packages/chain
pnpm exec self-agent register open --session ../.self/faceprint-service.mainnet.session.json   # prints the QR URL: open it on the laptop, scan with the Self app
pnpm exec self-agent register wait --session ../.self/faceprint-service.mainnet.session.json
cd ../.. && FACEPRINT_CHAIN=celo pnpm --filter @faceprint/chain agents:register -- --only=faceprint-service --link           # dry run
FACEPRINT_CHAIN=celo FACEPRINT_MAINNET=confirm pnpm --filter @faceprint/chain agents:register -- --only=faceprint-service --link --send
```

A background watcher from 5 Dec is already waiting on this session.

## 4. Start the service and the dashboard on mainnet (confirm first)

```bash
# the first start sends one tx: approve the registry to pull USDT for settleDirect
FACEPRINT_CHAIN=celo FACEPRINT_MAINNET=confirm SEED_BRAND_AGENT=0 DATA_DIR=~/.faceprint/data/celo \
  pnpm --filter @faceprint/service start
# add RENDER_REAL=1 GEMINI_API_KEY=… for real images (still capped at 20 images / $1 a day)

FACEPRINT_CHAIN=celo FACEPRINT_MAINNET=confirm WALLETCONNECT_PROJECT_ID=… \
  pnpm --filter @faceprint/web build && FACEPRINT_CHAIN=celo pnpm --filter @faceprint/web start
```

The dashboard runs on this laptop (no hosting until you say so). The brand owner
connects in one of two ways:

- **MetaMask:** their MetaMask extension on this laptop.
- **WalletConnect:** their phone wallet scans the QR. This needs `WALLETCONNECT_PROJECT_ID`.

**MiniPay** only opens a page inside its own browser, so it needs a public
https URL, which means hosting. See "Needs you" below.

## 5. With the brand owner (dashboard, mainnet)

The brand owner (the demo brand is a local running club) uses one wallet for both roles.

| # | Step | Who pays | Cost (est.) |
| --- | --- | --- | --- |
| 1 | Connect the wallet, **Sign in** (signature only) | — | 0 |
| 2 | Brand → **Create Altana wallet**. Back up the admin key: it lives in this browser only | — | 0 |
| 3 | Fund the Altana wallet with the buttons, or send from their wallet: **0.1 USDT** and **5 CELO** | their wallet | 2 transfers ~0.01 CELO |
| 4 | **Create managed agent**: keys are made and sealed on the service; the tab says so | — | 0 |
| 5 | **Register with Self**: they scan the QR with the Self app and their passport. The agent is linked to their wallet as the human, on Celo mainnet | Self relayer | 0 |
| 6 | **Register identity**: ERC-8004 `register`, then `setAgentWallet` to the Altana wallet (signed in the browser) | their wallet | ~0.17 CELO |
| 7 | **Quote**, then **Grant session**: cap e.g. 0.1 USDT/day (one 0.02 image + one 0.06 video), 24 h; allowlist USDT.approve + registry.pay | Altana wallet | ~1.6 CELO (Sepolia 0.42 × 3.8) |
| 8 | Creator → **Create licence**: e.g. 0.02 USDT, cap 5, 9:16, do-not list: no alcohol, no medical or performance claims, no politics | their wallet | ~0.064 CELO |
| 9 | **Photos**: read the plain-English terms, tick consent, upload, sign. Synthetic reference only (see "Needs you") | — | 0 |
| 10 | Brand → **Request render** on that licence. Steps stream live: Self check → 402 → pay → render → receipt **self-paid** | Altana wallet: price in USDT + relay ~0.75 CELO; service: settle ~0.055 CELO | |
| 11 | **Verify** page with the settle tx or the renderHash | — | 0 |
| 12 | Creator → **Revoke** the licence: renders are refused and the reference photos deleted | their wallet | ~0.007 CELO |
| 13 | Brand → **Request render** again: refused `revoked` | — | 0 |
| 14 | Brand → **Revoke session**: the agent can no longer spend | Altana wallet | ~1.5 CELO (Sepolia 0.38 × 3.8) |

The Altana relay fees are estimates: Sepolia quotes scaled by the base-fee
ratio, 200 / 52.5. Use the **Quote** buttons first, because the relay prices
its own legs.

### CELO and USDT per person, from their own wallet

| Person | CELO | USDT |
| --- | --- | --- |
| You (platform: deployer 0.7 + service 0.7) | **1.4** | 0 |
| Brand owner's wallet (identity, licence, revoke, transfers) | **0.5** | 0.1 (sent on to the Altana wallet) |
| Brand owner's Altana wallet (grant, one or two renders, revoke) | **5** (sent from their wallet; so their wallet needs **5.5** in total) | **0.1** |

The Self scans cost nothing: the Self relayer submits them.

## 6. After

- Record every tx link in `docs/MAINNET-EVIDENCE.md`. Check each with `verify:tx`: it must show the tag `celo_ec48d82b2245`, or `altana,celo_ec48d82b2245` for Altana intents.
- Stop the service, or keep it running for judging, at your call.

## Needs you

- **"confirm"** for steps 2, 3 (link), 4 and 5. Nothing mainnet runs without it.
- **Funding:** 1.4 CELO to the platform keys. The brand owner brings about 5.5 CELO and 0.1 USDT.
- **Synthetic faces only:** your standing rule. On mainnet the brand owner's
  licence should use a synthetic reference photo, or none. Say if you want to
  change that for their own face.
- **MiniPay:** needs a public https URL, which means hosting, frozen until you say so.
  Without it: MetaMask, or WalletConnect (needs `WALLETCONNECT_PROJECT_ID`).
- **Real images on mainnet:** decide whether to set `RENDER_REAL=1` (Gemini key needed; same cap).

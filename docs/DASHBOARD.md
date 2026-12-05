# Dashboard

`web/` is the Faceprint dashboard (Next.js 16, wagmi 3). It runs locally against
Celo Sepolia today. The network is picked by config only (`FACEPRINT_CHAIN`).

## Run

```bash
# service (Sepolia, state outside the repo)
FACEPRINT_CHAIN=celoSepolia DATA_DIR=~/.faceprint/data/celoSepolia pnpm --filter @faceprint/service start
# dashboard on http://localhost:3000
FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/web dev
```

Config, read at build time by `web/next.config.ts`:

| Variable | Meaning |
| --- | --- |
| `FACEPRINT_CHAIN` | `celoSepolia` (default) or `celo`; picks the chain, the registry (`deployments/<net>.json`) and the token (USDC / USDT) |
| `FACEPRINT_SERVICE_URL` | the render service (default `http://localhost:8402`) |
| `ATTRIBUTION_CODE` | from the repo's `.env`; browser transactions carry it as their ERC-8021 suffix |
| `WALLETCONNECT_PROJECT_ID` | enables the WalletConnect button (optional) |
| `FACEPRINT_MAINNET=confirm` | required at build time before the dashboard sends anything on mainnet |

The service allows the dashboard's origin through `WEB_ORIGINS` (default `http://localhost:3000`).

## One login

- Connect an injected wallet (MetaMask, or the MiniPay browser, which connects
  by itself) or WalletConnect.
- Sign in by signing a short challenge. The service answers with a 1-hour token.

The same account uses both tabs.

## Creator tab

- **Create a licence:**
  - price per render, render cap and formats;
  - do-not categories plus extra words;
  - expiry.
  It is one tagged `registerLicence` transaction from your wallet.
- **Reference photos:**
  - The licence terms are shown in plain English.
  - You must tick an explicit consent box.
  - Your wallet signs the terms together with the image hashes.
  - Photos are stored encrypted outside the repo. Previews are private links
    that expire after 5 minutes.
- **My licences and earnings:** read from on-chain receipts (`RenderSettled`).
- **One-tap revoke:** a tagged `revoke` transaction. The service then deletes
  the reference photos, and every preview link stops working. The revocation
  watcher does the same within 20 s if the tab is closed.

## Brand tab

1. **Altana wallet.**
   - Its admin key is created in the browser and stays there. It is never sent
     to the service.
   - Funding instructions, plus buttons to send USDC and CELO from your wallet.
2. **Brand agent (managed).**
   - The service creates the agent's keys and keeps them sealed: one key for
     the Self Agent ID, one for the Altana session.
   - The tab says so plainly.
   - **Register with Self** shows the Self QR (a linked registration with you
     as the human; Celo mainnet). The tab then polls the registry.
   - **Register identity:** your wallet mints the agent's ERC-8004 identity. The
     Altana wallet then signs to become its `agentWallet`.
3. **Session.**
   - You choose the daily cap and the expiry. The allowlist is fixed to
     `USDC.approve` + `FaceprintRegistry.pay`.
   - The browser grants it to the agent's public session key. The service
     checks on-chain that the account holds that key.
   - **Revoke session** is one tap. Grant and revoke both show a CELO quote first.
4. **Request a render:** licence, format and prompt. Each step streams live:
   Self check → 402 → pay → render → receipt.
5. **Budget used today:** the account's own `spendInfos` for the session key.
6. **Receipts:** labelled `self-paid` (your own licence) or `paid by brand`.

**Try as anonymous bot** (on the landing page and the Brand tab): an agent with
no Self ID is refused before any 402.

## Verify page

`/verify?q=<settle tx hash | renderHash>` shows the on-chain receipt:

- licence, payer, amount and format;
- renderHash and promptHash;
- the attribution tag check;
- the service's label, renderer and payment tx.

## Tests

Playwright drives the real dashboard against Sepolia. An injected EIP-1193
wallet answers on the Node side with test keys from the gitignored
`.env.celoSepolia.keys`. Traces and videos are off, so no key lands in an
artifact.

```bash
pnpm --filter @faceprint/web test:e2e                # anon refusal, verify, brand tab (read-only)
E2E_SEND=1 pnpm --filter @faceprint/web test:e2e     # + creator licence, consent upload, revoke (Sepolia txs)
E2E_RENDER=1 pnpm --filter @faceprint/web test:e2e   # + brand render paid from the Altana session
E2E_OVERCAP=1 pnpm --filter @faceprint/web test:e2e  # + the account blocks the pay once the day's cap is spent
```

Screenshots: `docs/screenshots/`.

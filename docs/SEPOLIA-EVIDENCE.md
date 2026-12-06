# Sepolia evidence

Celo Sepolia, registry v2 `0x912fdf9f…730a`. Self Agent IDs on Celo mainnet
(brand agent: Self #269). Every Faceprint tx carries `celo_ec48d82b2245`;
Altana intents carry `altana,celo_ec48d82b2245`. Reproduce any row with
`FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain verify:tx -- <hash>`.

## A. Two-person flow (the real job's shape), 5 Dec 2026

A second person, `creator-test` (`0x84278A4a…779B`, Sepolia-only test wallet),
licenses a synthetic face; the user's account pays as brand from its Altana
wallet through the escrow path.

| Step | Result | Evidence |
|---|---|---|
| Fund creator-test with gas from the user's account | 0.06 CELO, tagged | [tx](https://celo-sepolia.blockscout.com/tx/0xb044942be8b7cf698a266a812a203162e2bb93f1cc35dd693f5c14f10fb04177) |
| creator-test registers licence #4 (0.01 USDC/render, do-not list) | ok, tagged | [tx](https://celo-sepolia.blockscout.com/tx/0x0eae32f272f7546c55d0c6c3fbd144fc20d62000c3af2197e93ee74f36104aa4) |
| Brand agent (Self #269) requests a render → 402 → `pay` from the Altana wallet | `JobPaid`, `selfPaid: false`, tag `altana,celo_ec48d82b2245` | [tx](https://celo-sepolia.blockscout.com/tx/0x0a63d57e25d4217c055e32c485bbb81af56fa8a45498f42ca46e837454bf4615) |
| Service renders, then `settle` | `RenderSettled` receipt #2; receipt label **paid by brand**; creator-test balance 0.01 USDC | [tx](https://celo-sepolia.blockscout.com/tx/0x45cbef384d0553c70effa1e4ad2bef03e9a9c5efe9a64e4da46fcfc266d3dc50) |

Housekeeping: test licence #2 revoked ([tx](https://celo-sepolia.blockscout.com/tx/0xd2ba9daf5632d5253b296676d47ca81d0f313ccc14c3134707b85317f1ca539b)).

## B. Standard x402 "exact" end to end, 5 Dec 2026

The brand agent (Self #269) pays with x402 v2 `exact` from a plain wallet (its
Self key on Sepolia, `0x8d6D…e602`, funded with 0.1 test USDC; no Altana), via
the Celo facilitator `api.x402.sepolia.celo.org`. Script: `pnpm exact:sepolia`.

| Step | Result | Evidence |
|---|---|---|
| anon-bot, no Self Agent ID | 403 `unverified_agent`; **no `PAYMENT-REQUIRED` header**: refused before any 402 | refusal log |
| Brand agent: 402 → signed EIP-3009 authorization → facilitator `verify` + `settle` | USDC from the agent's wallet to the service | [facilitator settle](https://celo-sepolia.blockscout.com/tx/0x251b2f255d82996fde89ecbfd5b9881af249e31b51d1501fd6509e7d381d4695) |
| Service `settleDirect` pays creator-test | `RenderSettled` receipt #3, tagged; receipt label **paid by brand**; creator-test balance 0.02 USDC (0.01 escrow + 0.01 exact) | [tx](https://celo-sepolia.blockscout.com/tx/0x0e05f578d08141056383b52afc45923222782e0d3cf3e2fb20b5d6cb0980f2ee) |

**Finding: the facilitator does not tag its settlement tx.** Our 402 declares the
builder-code extension and, from the second run on, the client echoes it into the
payment payload (`BuilderCodeClientExtension`). The Celo Sepolia facilitator still
submits `transferWithAuthorization` with no ERC-8021 suffix
([second run](https://celo-sepolia.blockscout.com/tx/0xb083dfc56f58417eea0f2c18b3822c4dd11c0f9116bc12618d30af11717897a1));
its `/supported` lists only `eip2612GasSponsoring` and `payment-identifier`
extensions. Every tx Faceprint itself sends (here `settleDirect`) is tagged. Worth
raising with the Celo x402 team.

## C. Real images: pipeline proven with a placeholder face; Gemini waits for an API key

Built and tested (`service/src/media.ts`, `mediaRoutes.ts`, `renderer.ts`; 62 service tests):
reference photos are uploaded only with the creator's wallet signature over the
plain-English terms, stored AES-256-GCM-encrypted outside the repo
(`~/.faceprint/media/<chain>`), shown only through private 5-minute links,
and **deleted on revoke** (dashboard call after the revoke tx, any render refused
as revoked, and a 20-second watcher), which also kills every link handed out.
`GeminiRenderer` sends the licence's reference photo, asks for a synthetic adult,
enforces the persisted 20-image / $1-a-day cap, and measures cost per image from
token usage. Script: `pnpm real:sepolia -- --send [--mock-face]`.

Sepolia run with `--mock-face` (a flat placeholder PNG, no face, no model call):

| Step | Result | Evidence |
|---|---|---|
| creator-test registers licence #5 (0.01 USDC, 9:16 only) | ok, tagged | licence #5 |
| Creator sees the terms in plain English and signs consent over terms + image hash | upload accepted, stored encrypted | consent log |
| Brand agent pays (exact) and gets a 9:16 render with the reference on file | 200, label **paid by brand** | [settle](https://celo-sepolia.blockscout.com/tx/0xaca5df80d9c747d43b7fc67b116a8fc56429e2fc41a0a55bc86a59fb33bd177b) |
| Private preview link before revoke | 200, `cache-control: private, no-store` | |
| creator-test revokes; brand agent asks again | 403 `revoked`; reference photo **deleted** (purge log: licence 5, 1 file); media folder empty | [revoke](https://celo-sepolia.blockscout.com/tx/0x75b9f087bb41f01adb501711846de76a8d21b4e6fc048262e4dccc2ff2a6f860) |

In this run the dashboard-style purge call came a moment before the RPC node saw
the revoke and answered 409; the refused render purged instead. The endpoint now
re-reads for up to 9 s before giving up.

**Pending:** the real run (Gemini synthetic reference face → one 9:16 running ad, cost
per image printed) needs `GEMINI_API_KEY` in `.env`.

## D. Brand tab on the creator's own licence, Altana session at 0.2 USDC/day, 6 Dec 2026

The account's Altana wallet re-granted the brand agent's session key with the
same allowlist (`USDC.approve` + `FaceprintRegistry.pay`): 0.2 USDC per day,
until 9 Dec 2026 16:39 UTC, relay fees up to 5 CELO per day
([grant](https://celo-sepolia.blockscout.com/tx/0x73c96261984575f81466a1e54f548dbc3c0787d259f6ca979801148d8a60827a), 0.181 CELO).
Then one image and one video from the Brand tab (Playwright, real Gemini), on
licence #10: Rohit Shukla's own face, his photo uploaded with his signed consent
([licence](https://celo-sepolia.blockscout.com/tx/0xea19a3dd7dadffb0fae79e2f9f25de0d0d86ed12dca8b945ab31b181f07742e5)).

| Render | Paid from the session | Settled | Cost | Label |
|---|---|---|---|---|
| Image 9:16, 0.02 USDC | [pay](https://celo-sepolia.blockscout.com/tx/0xb2054fbc87ec566ca246ad77a4f479d8d4b18c6a3c75395b1631d3fd88344f4b) | [settle](https://celo-sepolia.blockscout.com/tx/0xe931298893c7de9a3fd60a5be6d1a0f5c47b72e59bad676fb3416f985f68fd45) | $0.0388 gemini-2.5-flash-image | self-paid |
| Video 4 s 9:16, 0.06 USDC | [pay](https://celo-sepolia.blockscout.com/tx/0xdbbf41065d182b840d6e127331e3144c912db345a290822edb6bd021800d34fc) | [settle](https://celo-sepolia.blockscout.com/tx/0x4d3071e66a5871731a31b221da723447a25f07532089a21f2a53ddcb8959856b) | $0.0388 first frame + $0.278 gemini-omni-1.2-flash | self-paid, "AI-generated · licensed likeness" |

The label is **self-paid** because the brand account and the creator are the
same wallet. Each session payment cost 0.189 CELO in relay fees; the relay
wants about 0.41 CELO in the wallet before it accepts a payment.


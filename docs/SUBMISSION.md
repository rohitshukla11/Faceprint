# Loops submission: paste-ready text

Agents Open for Business, tracks: **Self Agent ID: Verified Agent Payments** and
**Altana Smart Agentic Wallets**. Each section below is one Loops field. Text
in a block is meant to be pasted as is. Fields marked *you* are yours to fill
in.

Status as of 7 Dec 2026, so every claim matches what runs:

- **Celo mainnet:**
  - FaceprintRegistry deployed;
  - faceprint-service registered as ERC-8004 #10302;
  - brand agent is Self #269; a second agent of the same person is Self #284;
  - licence #1 registered;
  - the brand agent funded with USDT;
  - one real image paid with x402 `exact` through the Celo facilitator, then a tagged `settleDirect` to the creator (receipt #1, **self-paid**).
- **Celo Sepolia:**
  - the full flow, including the Altana session (grant, pay, over-cap refusal, revoke) and the per-human limit demo.
- **Altana on mainnet:** not run yet.
- **Labels:** renders where the brand and the creator are the same person are labelled **self-paid**.

---

## Project name

```
Faceprint
```

## Tagline / one-line pitch

```
License your face for AI ads: verified agents pay per render, on your terms.
```

## Description

```
Faceprint lets creators license their face to AI agents, and get paid every time one renders an ad with it.

The job. A brand's agent needs an ad with a real person's face. Today that means emailing for permission, a contract, an invoice, and hoping the agent never uses the face for something the person would refuse. With Faceprint the creator signs standing terms once, on Celo: price per image and per video, render cap, formats, expiry, and a do-not list (no alcohol, no medical claims, no politics). Any verified agent can then render inside those terms without waiting for the creator, and anything outside them is refused before payment. The creator can revoke at any moment: renders stop and their reference photos and videos are deleted.

How an agent buys a render
1. Self Agent ID decides who is served. Every request is signed by the agent's Self key. The service checks it before any price is quoted: a real adult who passes OFAC, and a daily render limit per person, keyed on Self's unique-person ID, so a second agent registered by the same person shares the same limit. If the agent presents an ERC-8004 identity, the same person must own it. An agent without a Self ID is refused before it ever sees a 402.
2. x402 quote and payment in USDT (USDC on Sepolia). Standard x402 "exact" through the Celo facilitator, or an escrow scheme on our FaceprintRegistry so the job is refunded if the render fails.
3. The brand's Altana Smart Agentic Wallet pays (escrow path). The brand grants its agent a session key that can only call token.approve and FaceprintRegistry.pay, up to a daily cap, until expiry. Past the cap or off the allowlist, the account itself refuses. One transaction revokes it. Run end to end on Celo Sepolia; not yet on mainnet.
4. The render. Gemini image generation with the licensed reference photo; optional 4-second video (Gemini Omni Flash) at the licence's video multiplier. Every output is labelled "AI-generated · licensed likeness".
5. A public receipt. The registry settles to the creator and emits a receipt with the render's hash; anyone can verify a render by its hash or settle transaction. A render paid by the creator's own agent is labelled "self-paid".

On Celo mainnet: FaceprintRegistry 0xdd89ee7a92155fcde9a28b10f592f046ed1b4773; the render service is ERC-8004 agent #10302; the brand agent is Self agent #269. Every transaction Faceprint sends carries the attribution tag celo_ec48d82b2245 (ERC-8021). Evidence: docs/MAINNET-EVIDENCE.md and docs/SEPOLIA-EVIDENCE.md.

Code: Self check in service/src/self.ts and service/src/app.ts (POST /render); Altana session in packages/chain/src/altana.ts; registry in contracts/; dashboard in web/; agent CLI in agent/.
```

## Repository URL

```
https://github.com/rohitshukla11/Faceprint
```

## How it uses Self Agent ID (Self track details)

Loops asks for an x402 transaction hash and the file and line where the check
happens.

```
Self Agent ID decides who is served, before any price is quoted:
- Every POST /render must be signed by a Self agent key. The service verifies it with SelfAgentVerifier on Celo mainnet (real documents): age 18+, OFAC by name (ofac[1] and ofac[2]), and a unique-person nullifier. An agent with no Self ID gets 403 and never sees a 402. Check: service/src/app.ts:187 (verifier.verify) and service/src/self.ts:44 (checkResult).
- The daily render limit is keyed on Self's unique-person ID (the nullifier), not on the agent or a wallet: service/src/app.ts:205-207. Two agents registered by the same person (Self #269 and Self #284) share one count; with the limit at 2 per day, agent A renders twice and agent B is refused 429 before any payment request (docs/demo/quota-demo.txt).
- If the agent names an ERC-8004 identity, its owner must be the same human as the Self agent: service/src/app.ts:195-201.
- Only then the 402: x402 v2 "exact" in USDT through the Celo facilitator, paid from the agent's Self key, then a tagged FaceprintRegistry.settleDirect pays the creator.

Self agent IDs (Celo mainnet): #269 (brand agent), #284 (second agent of the same person, used for the per-human limit).
x402 transaction hash (mainnet): facilitator payment 0x6891a433e5ee06b31c81fa5145c79698308f7eb98d7ec414d0eeb7cca7fb933b (0.02 USDT, agent #269 → PayTo 0x245C…9A56), then settleDirect 0xe1711e1e45c10cc8633ce00a88a76ecf7b0f619fb5461caacd4c5c188341e245 (receipt #1, real Gemini image, self-paid: the creator is the agent's own human). On Sepolia: facilitator settle 0x251b2f255d82996fde89ecbfd5b9881af249e31b51d1501fd6509e7d381d4695, settleDirect 0x0e05f578d08141056383b52afc45923222782e0d3cf3e2fb20b5d6cb0980f2ee.
```

## How it uses Altana (Altana track details)

Loops asks for the Altana wallet address, the session key limits and a revoke
transaction hash. Everything below ran on **Celo Sepolia**; the mainnet run is
not done yet.

```
The brand agent never holds the brand's funds. The brand's Altana Smart Agentic Wallet grants the agent a session key, and the account enforces the limits on-chain:
- Allowlist: token.approve + FaceprintRegistry.pay only (packages/chain/src/altana.ts, faceprintSessionPermissions).
- Spend cap: per token, per day (0.2 USDC/day in the dashboard demo session).
- Expiry: 3 days in the demo session.
- One admin intent revokes it; the admin key stays in the owner's browser and never reaches the service.

Altana wallet (Celo Sepolia): 0xe17446C4bF00c53E961B1Cfbd3115f263282eecC
Session grant (0.2 USDC/day until 9 Dec 16:39 UTC): 0x73c96261984575f81466a1e54f548dbc3c0787d259f6ca979801148d8a60827a
Session payments: image 0xb2054fbc87ec566ca246ad77a4f479d8d4b18c6a3c75395b1631d3fd88344f4b, video 0xdbbf41065d182b840d6e127331e3144c912db345a290822edb6bd021800d34fc (self-paid: the brand and the creator are the same person)
Spike, both register modes: grant 0xbda4bd15ce576efb1be162bb8c80a4f069de7ea28713253984c0570e6b5bf4a1, pay within cap 0x2769718c6365daea5359cc9cd8fdffd548e2ee0a094dcf82f1bb312e52cb8136, over-cap pay blocked (spend_limit_exceeded), off-allowlist calls blocked (call_not_permitted), revoke 0x26c1799b6a4654815d31054d1ce9420c9bc84c48c8f414cc8b7e1597305baa31, pay after revoke blocked. Details: docs/ALTANA-SPIKE.md.
Celo mainnet: not run yet.
```

## Agent wallet

The address the agent's transactions come from. faceprint-service's ERC-8004
identity was registered from it, and it sends every `settleDirect`.

```
0x245CC5c35388842454faf172172b2b4031Aa9A56
```

## ERC-8004 agent ID (mainnet)

```
10302
```

faceprint-service on the ERC-8004 identity registry
`0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`
([register tx](https://celo.blockscout.com/tx/0x971d2e3793d7aecf7d9cad3c395cd4da3e2fc9900cec1e6fe324199ab647f261)).
The brand agent has an ERC-8004 identity on Sepolia only (#1231).

## Self Agent ID (mainnet agentId)

```
269
```

## Attribution tag

```
celo_ec48d82b2245
```

## x402 PayTo address

```
0x245CC5c35388842454faf172172b2b4031Aa9A56
```

## Contract and agent addresses (Celo mainnet)

| What | Address |
|---|---|
| FaceprintRegistry | [0xdd89ee7a92155fcde9a28b10f592f046ed1b4773](https://celo.blockscout.com/address/0xdd89ee7a92155fcde9a28b10f592f046ed1b4773) |
| faceprint-service (ERC-8004 #10302, x402 PayTo, settles) | [0x245CC5c35388842454faf172172b2b4031Aa9A56](https://celo.blockscout.com/address/0x245CC5c35388842454faf172172b2b4031Aa9A56) |
| Brand agent, Self #269 (signs requests, pays x402 `exact`) | [0x8d6D833d838875629b8668Afbc4116cC046Be602](https://celo.blockscout.com/address/0x8d6D833d838875629b8668Afbc4116cC046Be602) |
| Second agent of the same person, Self #284 | [0xCc828672b63fD30783F47Cfa67bBcbe8095a10FD](https://celo.blockscout.com/address/0xCc828672b63fD30783F47Cfa67bBcbe8095a10FD) |
| Self Agent ID registry | [0xaC3DF9ABf80d0F5c020C06B04Cced27763355944](https://celo.blockscout.com/address/0xaC3DF9ABf80d0F5c020C06B04Cced27763355944) |
| Payment token, USDT | [0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e](https://celo.blockscout.com/address/0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e) |
| Registry owner (deployer) | [0xefE623Bf038d11dA4Ef6AE2dd82107f805580A17](https://celo.blockscout.com/address/0xefE623Bf038d11dA4Ef6AE2dd82107f805580A17) |

## What's new since 20 Nov

```
Likeness, the same idea, exists on other chains. Faceprint is its Celo build and is new code: the repository starts on 5 Dec 2026 and nothing was copied from the other builds. New here:
- Standing licences instead of per-ad approval. The creator signs terms once on-chain (price per image and video, cap, formats, expiry, a hashed do-not list); renders inside them need no approval, and anything outside is refused before payment.
- FaceprintRegistry on Celo: licences, revoke, escrow pay and refund, settleDirect for standard x402, public receipts keyed by render hash.
- Self Agent ID as the gate, with the daily limit keyed on the person rather than the agent.
- x402 v2 with two schemes: the Celo facilitator's "exact", and a faceprint-escrow scheme paid from an Altana session key.
- Managed brand agents whose spending sits inside an Altana session the owner grants and revokes from the dashboard.
- ERC-8021 attribution on every transaction, enforced by a build check (scripts/check-tags.sh).
- Gemini image and video renders, labelled "AI-generated · licensed likeness"; reference photos encrypted at rest and deleted on revoke.
```

## Mainnet evidence (Celo, all tagged `celo_ec48d82b2245`)

| Step | Transaction |
|---|---|
| Fund the deployer, 0.7 CELO | [0xd837…6e7d](https://celo.blockscout.com/tx/0xd8370275f0ab6c1aa75706f4cb6a3d181ebd84b39d4ed3a6d66d53e1c6756e7d) |
| Fund the service, 0.7 CELO | [0x0353…b2ff](https://celo.blockscout.com/tx/0x03537ec4bdfad08fe8822d84f21a59d6a94078a0c6955f02853c4fc7bcd4b2ff) |
| Deploy FaceprintRegistry | [0x296a…1a5d](https://celo.blockscout.com/tx/0x296aa2faf3b7bff4445f82f36254e88c0544ed4b30cffa6538edcc377c911a5d) |
| `setTokenAllowed(USDT, true)` | [0x6270…17f4](https://celo.blockscout.com/tx/0x6270e92b754aab29a1de4e0aae0657c6dfd236c5bfce99f68c38c74eeb7417f4) |
| `setService(0x245C…9A56, true)` | [0xf83c…5df3](https://celo.blockscout.com/tx/0xf83ca8e97c23a72982b1bdb5d0d1daf91598dc436929d464a0c84807703a5df3) |
| faceprint-service ERC-8004 `register` → #10302 | [0x971d…f261](https://celo.blockscout.com/tx/0x971d2e3793d7aecf7d9cad3c395cd4da3e2fc9900cec1e6fe324199ab647f261) |
| Swap 2 CELO → 0.096859 USDT (approve) | [0x8489…8e69](https://celo.blockscout.com/tx/0x848920062bba1d8f3eeb97d3e41c32e1288a31f1edac30e6cdb3ffed26408e69) |
| Swap 2 CELO → 0.096859 USDT (swap) | [0xaab2…f3ff](https://celo.blockscout.com/tx/0xaab2e335855a0267f4a459240ff41fc7b5ac289cefcde57ead50d1960f2cd3ff) |
| Licence #1, the account holder's own face, with consent | [0x392b…d5ab](https://celo.blockscout.com/tx/0x392ba8298a9a44bc039e67e888db3636449ce794e5cd62ff3dccdfd01b68d5ab) |
| 0.02 USDT to the brand agent's Self key | [0x8478…f53e](https://celo.blockscout.com/tx/0x84789bc573a8237559253e556e9ec73ad223f906b4a7049d514de9ecca4af53e) |
| Service approves the registry for `settleDirect` | [0x1582…97df](https://celo.blockscout.com/tx/0x1582f5518e7c139117bb65d45760ad3e997a5af1afa1ff8f501e79098ae697df) |
| x402 `exact` image: facilitator payment, 0.02 USDT (untagged: the facilitator adds no tag) | [0x6891…933b](https://celo.blockscout.com/tx/0x6891a433e5ee06b31c81fa5145c79698308f7eb98d7ec414d0eeb7cca7fb933b) |
| `settleDirect`: receipt #1, real image, **self-paid** | [0xe171…e245](https://celo.blockscout.com/tx/0xe1711e1e45c10cc8633ce00a88a76ecf7b0f619fb5461caacd4c5c188341e245) |

Self Agent ID registrations (Self relayer): #269 and #284, both under the account
holder `0x6834…10f2`.

---

## Fields for you to fill in

- **Team contacts** (*you*): name, email, Telegram and X for each member.
- **Payout wallet on Celo** (*you*).
- **Founder and/or project handles on X** (*you*).
- **Follow @Celo and @CeloDevs on X** (*you*).
- **Named user** (*you*). Who uses the agent, the job it does for them, and where users and volume came from. Today the one mainnet render is self-paid (the creator's own brand agent); say so unless an independent user has paid.
- **Region** (optional, *you*).
- **Logo, walkthrough video URL, demo URL, screenshots** (*you*). Screenshots are in `docs/screenshots/` (landing.png, brand-tab.png, verify-mainnet.png: the mainnet receipt). There is no hosted demo yet.
- **Public X post** (required for the Self track): a post from a team member with what you built, a demo clip and the repo link, tagging @selfxyz and @Celo.

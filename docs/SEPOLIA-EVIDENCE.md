# Sepolia evidence

Celo Sepolia, registry v2 `0x912fdf9f…730a`. Self Agent IDs on Celo mainnet
(cafe agent: Self #269). Every Faceprint tx carries `celo_ec48d82b2245`;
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
| Cafe agent (Self #269) requests a render → 402 → `pay` from the Altana wallet | `JobPaid`, `selfPaid: false`, tag `altana,celo_ec48d82b2245` | [tx](https://celo-sepolia.blockscout.com/tx/0x0a63d57e25d4217c055e32c485bbb81af56fa8a45498f42ca46e837454bf4615) |
| Service renders, then `settle` | `RenderSettled` receipt #2; receipt label **paid by brand**; creator-test balance 0.01 USDC | [tx](https://celo-sepolia.blockscout.com/tx/0x45cbef384d0553c70effa1e4ad2bef03e9a9c5efe9a64e4da46fcfc266d3dc50) |

Housekeeping: test licence #2 revoked ([tx](https://celo-sepolia.blockscout.com/tx/0xd2ba9daf5632d5253b296676d47ca81d0f313ccc14c3134707b85317f1ca539b)).

## B. Standard x402 "exact" end to end, 5 Dec 2026

The cafe agent (Self #269) pays with x402 v2 `exact` from a plain wallet (its
Self key on Sepolia, `0x8d6D…e602`, funded with 0.1 test USDC; no Altana), via
the Celo facilitator `api.x402.sepolia.celo.org`. Script: `pnpm exact:sepolia`.

| Step | Result | Evidence |
|---|---|---|
| anon-bot, no Self Agent ID | 403 `unverified_agent`; **no `PAYMENT-REQUIRED` header**: refused before any 402 | refusal log |
| Cafe agent: 402 → signed EIP-3009 authorization → facilitator `verify` + `settle` | USDC from the agent's wallet to the service | [facilitator settle](https://celo-sepolia.blockscout.com/tx/0x251b2f255d82996fde89ecbfd5b9881af249e31b51d1501fd6509e7d381d4695) |
| Service `settleDirect` pays creator-test | `RenderSettled` receipt #3, tagged; receipt label **paid by brand**; creator-test balance 0.02 USDC (0.01 escrow + 0.01 exact) | [tx](https://celo-sepolia.blockscout.com/tx/0x0e05f578d08141056383b52afc45923222782e0d3cf3e2fb20b5d6cb0980f2ee) |

**Finding: the facilitator does not tag its settlement tx.** Our 402 declares the
builder-code extension and, from the second run on, the client echoes it into the
payment payload (`BuilderCodeClientExtension`). The Celo Sepolia facilitator still
submits `transferWithAuthorization` with no ERC-8021 suffix
([second run](https://celo-sepolia.blockscout.com/tx/0xb083dfc56f58417eea0f2c18b3822c4dd11c0f9116bc12618d30af11717897a1));
its `/supported` lists only `eip2612GasSponsoring` and `payment-identifier`
extensions. Every tx Faceprint itself sends (here `settleDirect`) is tagged. Worth
raising with the Celo x402 team.

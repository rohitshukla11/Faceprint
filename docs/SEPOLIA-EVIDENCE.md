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

# Mainnet evidence (Celo, chain 42220)

Every transaction below carries the event's ERC-8021 attribution tag
`celo_ec48d82b2245`, checked with `verify:tx` (status success, tag present).
Explorer: celo.blockscout.com. RPC for the platform: Chainstack (Celo mainnet),
configured as `CELO_RPC_URL` in the gitignored `.env.celo.keys`.

## Platform, 6 Dec 2026

| Step | From | Transaction |
|---|---|---|
| Fund the deployer, 0.7 CELO | user `0x6834…10f2` | [0xd837…6e7d](https://celo.blockscout.com/tx/0xd8370275f0ab6c1aa75706f4cb6a3d181ebd84b39d4ed3a6d66d53e1c6756e7d) |
| Fund the service, 0.7 CELO | user `0x6834…10f2` | [0x0353…b2ff](https://celo.blockscout.com/tx/0x03537ec4bdfad08fe8822d84f21a59d6a94078a0c6955f02853c4fc7bcd4b2ff) |
| Deploy FaceprintRegistry | deployer `0xefE6…0A17` | [0x296a…1a5d](https://celo.blockscout.com/tx/0x296aa2faf3b7bff4445f82f36254e88c0544ed4b30cffa6538edcc377c911a5d) |
| `setTokenAllowed(USDT, true)` | deployer | [0x6270…17f4](https://celo.blockscout.com/tx/0x6270e92b754aab29a1de4e0aae0657c6dfd236c5bfce99f68c38c74eeb7417f4) |
| `setService(0x245C…9A56, true)` | deployer | [0xf83c…5df3](https://celo.blockscout.com/tx/0xf83ca8e97c23a72982b1bdb5d0d1daf91598dc436929d464a0c84807703a5df3) |
| faceprint-service ERC-8004 `register` → **agent #10302** | service `0x245C…9A56` | [0x971d…f261](https://celo.blockscout.com/tx/0x971d2e3793d7aecf7d9cad3c395cd4da3e2fc9900cec1e6fe324199ab647f261) |
| 7 Dec: #10302 `setAgentURI`, adds the API endpoint `https://faceprint.onrender.com/api`; other fields unchanged | service `0x245C…9A56` | [0xc724…cc9c](https://celo.blockscout.com/tx/0xc724c29435b27fe4d2414fe036f2e473480ecb37fcd4cb42a521af01d47ecc9c) |

- **FaceprintRegistry:** [`0xdd89ee7a92155fcde9a28b10f592f046ed1b4773`](https://celo.blockscout.com/address/0xdd89ee7a92155fcde9a28b10f592f046ed1b4773), owner `0xefE623Bf038d11dA4Ef6AE2dd82107f805580A17`, token USDT `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e`, service `0x245CC5c35388842454faf172172b2b4031Aa9A56`.
- **faceprint-service:** ERC-8004 agent #10302 on `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`; its owner, `0x245C…9A56`, is the entry's agent wallet.

## USDT for the first mainnet renders

CELO traded at about $0.048 (Uniswap v3 CELO/USDT, CELO/USDC and CELO/cUSD
pools and CoinGecko all agreed), so 2 CELO bought 0.096859 USDT (fee tier
0.01%, 3% minimum-out guard), from the user's account:

| Step | Transaction |
|---|---|
| `CELO.approve(SwapRouter02, 2 CELO)` | [0x8489…8e69](https://celo.blockscout.com/tx/0x848920062bba1d8f3eeb97d3e41c32e1288a31f1edac30e6cdb3ffed26408e69) |
| `SwapRouter02.exactInputSingle` CELO → USDT | [0xaab2…f3ff](https://celo.blockscout.com/tx/0xaab2e335855a0267f4a459240ff41fc7b5ac289cefcde57ead50d1960f2cd3ff) |

Scripts: `fund:mainnet`, `deploy:registry`, `agents:register`, `swap:mainnet`
(each a dry run unless `FACEPRINT_MAINNET=confirm … --send`).

## Self track: one image paid with x402 `exact`, 6 Dec 2026

Script: `pnpm exact:mainnet` (plan by default; each step recorded in
`deployments/mainnet.json` → `exactRender` and never sent twice). The creator is
the account holder, licensing their own face with their signed consent, and the
brand agent (Self #269) belongs to the same person, so the receipt is labelled
**self-paid**.

| Step | From | Transaction |
|---|---|---|
| Licence #1 on the account holder's own face: 0.02 USDT per image, cap 10, 30 days, video ×3, do-not list alcohol / claims / politics | user `0x6834…10f2` | [0x392b…d5ab](https://celo.blockscout.com/tx/0x392ba8298a9a44bc039e67e888db3636449ce794e5cd62ff3dccdfd01b68d5ab) |
| 0.02 USDT to the brand agent's Self key `0x8d6D…e602` (Self #269; the x402 payer) | user | [0x8478…f53e](https://celo.blockscout.com/tx/0x84789bc573a8237559253e556e9ec73ad223f906b4a7049d514de9ecca4af53e) |
| Service approves the registry to forward USDT (`settleDirect`), once | service `0x245C…9A56` | [0x1582…97df](https://celo.blockscout.com/tx/0x1582f5518e7c139117bb65d45760ad3e997a5af1afa1ff8f501e79098ae697df) |
| Reference photo uploaded with a consent signed by the creator's wallet | — | no transaction |
| First attempt: Self check passed, 402 issued, EIP-3009 authorization signed | — | Gemini refused the (revoked) API key, 502 `render_failed`, before the payment was settled: the authorization was never submitted and no USDT moved |
| Retry with a new key: x402 `exact`, the Celo facilitator moves 0.02 USDT from the agent's Self key to the service (PayTo) | facilitator `0x0d74…FB48` | [0x6891…933b](https://celo.blockscout.com/tx/0x6891a433e5ee06b31c81fa5145c79698308f7eb98d7ec414d0eeb7cca7fb933b) (untagged: the facilitator does not add tags) |
| Real image, gemini-2.5-flash-image ($0.0388); `settleDirect` pays the creator, `RenderSettled` receipt #1 | service | [0xe171…e245](https://celo.blockscout.com/tx/0xe1711e1e45c10cc8633ce00a88a76ecf7b0f619fb5461caacd4c5c188341e245) |

Receipt #1: licence #1, payer `0x8d6D…e602` (Self #269's key), 0.02 USDT, 9:16,
renderHash `0x21d69739141f24768b742c654bbe42b9fddbec8c0bf3c56bf86184e88a0a8c59`.
The Verify page (dashboard on mainnet) shows it as "Licensed and paid", attribution
tag verified, **self-paid** ([screenshot](screenshots/verify-mainnet.png)). The
service labels it self-paid because the agent's Self human is the creator; the
on-chain `selfPaid` flag is false because it only compares the payer address
(the agent's Self key) with the creator's wallet.

`verify:tx`: licence, funding, approve and `settleDirect` succeeded and carry
`celo_ec48d82b2245`; the facilitator's payment succeeded with no tag.

## Live site: one image paid with x402 `exact`, 7 Dec 2026

The live site is https://faceprint.onrender.com: the website and the service in
one container, with the API at `/api`. The same script ran against the live API
(`pnpm exact:mainnet -- --run=live --url=https://faceprint.onrender.com/api`).
Each step ran once and is recorded under `exactRender.runs.live`.

| Step | From | Transaction |
|---|---|---|
| Reference photo for licence #1 uploaded to the live site, with a fresh consent signed by the creator's wallet | — | no transaction |
| 0.02 USDT to the brand agent's Self key `0x8d6D…e602` (Self #269) | user `0x6834…10f2` | [0x7a5f…34ed](https://celo.blockscout.com/tx/0x7a5f2026221c797963ee3df7826b9c4d39a3ece5caabb8a83986c729c74e34ed) |
| x402 `exact`: the Celo facilitator moves 0.02 USDT from the agent's Self key to the service (PayTo) | facilitator | [0x8fdf…5969](https://celo.blockscout.com/tx/0x8fdff4c25f071565893e9b126dc40de230e6ec8936a17d31cb59f30277cf5969) (untagged) |
| Real image, gemini-2.5-flash-image ($0.0388); `settleDirect` pays the creator, receipt #3 | service | [0x7311…0b6c](https://celo.blockscout.com/tx/0x7311ef034e4c46b7305fdd32204084acb3a4471f3566c901d8f4b2b774350b6c) |

Receipt #3: licence #1, 0.02 USDT, 9:16, renderHash `0xb8dd61d909524a1f19d08ea62b8d7c98cf05fdb1e86d1525a804266c77235ce3`, labelled
**self-paid**: the creator is the agent's own human. Check it at
https://faceprint.onrender.com/verify?q=0xb8dd61d909524a1f19d08ea62b8d7c98cf05fdb1e86d1525a804266c77235ce3.
`verify:tx`: the funding and `settleDirect` carry `celo_ec48d82b2245`; the
facilitator's payment succeeded with no tag.

### Funding for the demo-video render, 7 Dec 2026

A video under licence #1 costs 0.06 USDT (0.02 × 3). The account topped up
with a swap, then funded agent #269's Self key. The script recorded this
under `exactRender.runs.demo-video`. The render itself happened in the demo
video: receipt #4, below.

| Step | From | Transaction |
|---|---|---|
| `CELO.approve(SwapRouter02, 0.6 CELO)` | user `0x6834…10f2` | [0x5f2d…dbdb](https://celo.blockscout.com/tx/0x5f2d98a67057732e8c5a80117822c566eb624cbaba7e24b5c4d5c009629fdbdb) |
| `SwapRouter02.exactInputSingle` 0.6 CELO → 0.029377 USDT | user | [0x176c…6936](https://celo.blockscout.com/tx/0x176c5694421e9b0be731f60edfc07b563cdd482ff785a114fd1b003041bc6936) |
| 0.06 USDT to the brand agent's Self key `0x8d6D…e602` (Self #269) | user | [0x4838…a2a1](https://celo.blockscout.com/tx/0x48386daed47a0ae74e926e683f6cf6f6802972b957b958e2471dbf172189a2a1) |

`verify:tx`: all three succeeded and carry `celo_ec48d82b2245`.

### Receipt #4: the demo video, 7 Dec 2026

Recorded for the demo video on the live site, with video switched on for the
recording. The brand agent (Self #269), adopted by the live service, paid
from its own key.

| Step | From | Transaction |
|---|---|---|
| x402 `exact`: the Celo facilitator moves 0.06 USDT (0.02 × 3) from the agent's Self key to the service | facilitator | [0x6654…e024](https://celo.blockscout.com/tx/0x6654e259729f410159eea4075e30ad57a890a468d583e63a7bfe3ef76edde024) (untagged) |
| Real 4-second video (gemini-omni-1.2-flash; first frame gemini-2.5-flash-image); `settleDirect` pays the creator, receipt #4 | service | [0x13ad…2afa](https://celo.blockscout.com/tx/0x13ad0be21db4e75513427f2d06c1692f1664585c4697bbec0ce91cea0b582afa) |

Receipt #4: licence #1, 0.06 USDT, video, renderHash `0x49c218e8aab21e69a54865f435ab9b6ef7f885e9be03c8843d4c2898a1dea60f`, labelled
**self-paid** and "AI-generated · licensed likeness". Check it at
https://faceprint.onrender.com/verify?q=0x49c218e8aab21e69a54865f435ab9b6ef7f885e9be03c8843d4c2898a1dea60f.
`verify:tx`: `settleDirect` carries `celo_ec48d82b2245`.

## Altana track: brand agent pays from an Altana session, 6 Dec 2026

The account holder is both the brand and the creator, so the paid render is
**self-paid**. Scripts: `agents:register`, `altana:mainnet`, `grant:session`, and
the agent CLI `render` (escrow path), against a mainnet service run locally (receipt #2 came before the live site was up). Every send was quoted first.

| Step | From | Transaction / result |
|---|---|---|
| a. brand-agent registers on the canonical ERC-8004 registry → **agent #10303**, owner = the account holder | user `0x6834…10f2` | [0x5a36…8406](https://celo.blockscout.com/tx/0x5a36bc49de0ae4da2b1932ef4e040e10f61e2e84e951e732d73e8445c2028406) |
| a. `setAgentURI`: cross-links ERC-8004 #10303 and Self #269 | user | [0xe662…1982](https://celo.blockscout.com/tx/0xe6626daf1b9dfedaccd5cd41986b0659b51d14db04ac02f5f2587409680b1982) |
| b. 15 CELO to the Altana wallet `0x805e…ceeB` | user | [0xfed0…2ab2](https://celo.blockscout.com/tx/0xfed06a98b74883c5c65c46033aeab43aa2817091850604707b4e39cbd6ed2ab2) |
| b. 0.04 USDT to the Altana wallet | user | [0x51bc…967a](https://celo.blockscout.com/tx/0x51bcddcf2a95925686230f4e2aa9219152761c12a8a0e038ae856f078c41967a) |
| c. Grant the session (`register:false`). Allowlist: `USDT.approve` + `FaceprintRegistry.pay`. Cap 0.05 USDT/day, relay-fee cap 2 CELO/day, expires after 24 h (7 Dec 19:07 UTC). Wallet charged 10.815 CELO (registration + relay fee) | Altana relay | [0xd945…40c9](https://celo.blockscout.com/tx/0xd945f4b03ae4e03adb03c37ae9f68effc627e08a47d73f0f032d935b7f2240c9) (**untagged**: Altana admin intents carry no tag) |
| d. `setAgentWallet(#10303 → Altana wallet)`, signed by the wallet | user | [0x0172…ec84](https://celo.blockscout.com/tx/0x01729e9b4cf07240703187cce094a4157214843a1069a709e8a628c36a4eec84) |
| e. Image under licence #1: the session key pays 0.02 USDT into escrow (`approve` + `pay`, `JobPaid`); relay fee 0.125 CELO | Altana relay | [0xd5ef…b29a](https://celo.blockscout.com/tx/0xd5ef76e87ca8a81f304c943652b9ef6905ce710ed28092adb0d540974391b29a), tag `altana,celo_ec48d82b2245` |
| e. Real image (gemini-2.5-flash-image, $0.0388); service `settle` → `RenderSettled` receipt #2, label **self-paid** | service | [0x42cd…6908](https://celo.blockscout.com/tx/0x42cdf9df5eb1eb492ddc93ac6104fa4158b9f7af03c6b148b597383add9f6908) |
| Top-up, 0.04 USDT, so step f meets the session cap rather than the wallet balance (approved separately) | user | [0x9e70…ec4d](https://celo.blockscout.com/tx/0x9e707b77c54e0795e72f2b9cc31e9004c21592264c39ea3c94adf3965b85ec4d) |
| f. Video request, 0.06 USDT (0.02 + 0.06 > 0.05) | — | **blocked by the account**: `spend_limit_exceeded`, "This session key's spending limit does not cover this in USD₮." No transaction, no render |
| g. Revoke the session, one admin intent; relay fee 0.076 CELO | Altana relay | [0x6fc4…3f89](https://celo.blockscout.com/tx/0x6fc49e46e457ce6ff39a11cb6be926dac2f30e2478f903783cd352c3e15c3f89) (untagged) |
| g. Image request after the revoke | — | **blocked**: "Key hash 0x8e3c…f648 is unknown". No transaction |

**Altana proof at a glance:**

| Step | Hash or exact result |
|---|---|
| Grant (0.05 USDT/day, 24 h, `USDT.approve` + `FaceprintRegistry.pay`) | `0xd945f4b03ae4e03adb03c37ae9f68effc627e08a47d73f0f032d935b7f2240c9` (untagged) |
| Pay from the session, 0.02 USDT | `0xd5ef76e87ca8a81f304c943652b9ef6905ce710ed28092adb0d540974391b29a` (tag `altana,celo_ec48d82b2245`) |
| Over-cap refusal, 0.06 USDT | relay error `spend_limit_exceeded`: "This session key's spending limit does not cover this in USD₮." No transaction |
| Revoke | `0x6fc49e46e457ce6ff39a11cb6be926dac2f30e2478f903783cd352c3e15c3f89` (untagged) |
| Refusal after the revoke, 0.02 USDT | relay error: "Key hash 0x8e3c45e1e47e5b4d7017ad5c223e37698643ca76bf000627d86e70a8c84ef648 is unknown". No transaction |

Second run, 7 Dec 2026: see the next section.

The refusals have no hash because the Altana relay rejects the intent while quoting it, before anything is sent. The grant and the revoke are untagged because `@altananetwork/sdk` 1.2.0 applies `appCode` only in `execute`; `grantSession` and `revokeSession` take no attribution.

**`verify:tx`:**
- Every transaction above succeeded.
- Those Faceprint sent carry `celo_ec48d82b2245`.
- The session pay carries Altana's `altana,celo_ec48d82b2245`.
- The grant and the revoke carry no tag (see [ALTANA-REVIEW.md](ALTANA-REVIEW.md), note 3).

**Balances after the run:**
- The account sent 15.228 CELO (15 of it to the Altana wallet) and 0.08 USDT.
- The Altana wallet spent 11.016 CELO and keeps 3.98 CELO and 0.06 USDT.
- Licence #1 is still active.

## Altana track, second session, 7 Dec 2026

The same brand agent (Self #269, ERC-8004 #10303) rendered through the live site
(`https://faceprint.onrender.com/api`) with the agent CLI `render` (escrow path).
The session was granted with `grant:session`. It was revoked with the same
`revokeAltanaSession` call that `altana:mainnet --step=revoke` uses, because that
step refuses to run twice. Every send was quoted first. Still **self-paid**: the
account holder is the brand, the creator and the payer.

| Step | Hash or exact result |
|---|---|
| Grant: `register:false`, `USDT.approve` + `FaceprintRegistry.pay`, 0.05 USDT/day, relay-fee cap 2 CELO/day, 24 h | [0x1933…9cfb](https://celo.blockscout.com/tx/0x1933c6a51244bdf74c0f6ed591556b23f97af3fc852c231f7ab620f35c909cfb) (untagged: SDK limit) |
| Session pay 0.02 USDT into escrow (`JobPaid`) | [0x84f7…b290](https://celo.blockscout.com/tx/0x84f758fcb32491708ed926c2dbbf8d899855390653019f1b672492800589b290), tag `altana,celo_ec48d82b2245` |
| Real image (gemini-2.5-flash-image); `settle` → receipt #5 | [0xa21d…9486](https://celo.blockscout.com/tx/0xa21d48e75ad32c854c097ab3459670ebc01e2891f0d026a24d422b30beb09486) |
| Session pay 0.02 USDT into escrow (`JobPaid`) | [0x9964…66b4](https://celo.blockscout.com/tx/0x99641b3d3318f4267f6062d1a19c2cd8b5a7db221c8ac6a02e0b9020991e66b4), tag `altana,celo_ec48d82b2245` |
| Real image; `settle` → receipt #6 | [0x44ad…fb05](https://celo.blockscout.com/tx/0x44ad10885f08eca27031c5db405a9963c0c344afb93bc53919f56752153bfb05) |
| Third payment, 0.02 USDT (0.06 for the day > 0.05) | **blocked**: `spend_limit_exceeded`, "This session key's spending limit does not cover this in USD₮." No transaction, no render |
| Revoke, one admin intent | [0x4aa8…9f58](https://celo.blockscout.com/tx/0x4aa87214d77aafa236120d9b2e96d1875f98a8196eebfbf84e5c13c78eb09f58) (untagged: SDK limit) |
| Payment after the revoke, 0.02 USDT | **blocked**: "Key hash 0x8e3c45e1e47e5b4d7017ad5c223e37698643ca76bf000627d86e70a8c84ef648 is unknown." No transaction |

All six transactions were checked with `verify:tx` and on celo.blockscout.com (status ok, blocks 84730832–84730973, 08:19–08:22 UTC).

The Altana wallet spent 0.452 CELO in all (grant, two pays, revoke) and 0.04 USDT. It keeps 3.53 CELO and 0.02 USDT. The 0.04 USDT went to the creator.

## A second verified person (Shivani Negi, buyer), 7 Dec 2026

Shivani Negi, named with her consent, was the person behind the buying agent. Her Self Agent ID was registered **wallet-free** with her Aadhaar: Self #299, agent `0xe398ad1def9785F1Be249Df2c1d1a60ED4424f9B`, 18+ and OFAC disclosed, registered 08:58:44 UTC. Self gives her a unique-person ID different from the builder's. The live service accepted her agent at 08:59:36 UTC. A first check had cached "not verified" for 60 s because it ran before the registration landed.

The payment and the render followed at 09:00:33–09:01:01 UTC (the submission deadline was extended to 14:00 UTC). The builder funded her agent, so the money is not independent: it went from the builder's account to her agent, and back to the builder as the creator.

| Step | Hash or result |
|---|---|
| Builder's account → her agent, 0.02 USDT (tag `celo_ec48d82b2245`), 09:00:33 | [0x5059…acb3](https://celo.blockscout.com/tx/0x5059602323b77591dfbd0b6f920fa2b3e7a7dbbadba099e7fb2f0819acb3acb3) |
| x402 `exact` payment to PayTo `0x245C…9A56` (Celo facilitator, untagged), 09:00:59 | [0x010d…2dd8](https://celo.blockscout.com/tx/0x010def941be34d24a6722569159b2548672c759de317351cb4ae3be25f812dd8) |
| Real image (gemini-2.5-flash-image); `settleDirect` → **receipt #7**, payer `0xe398…4f9B`, label **paid by brand** (the service's label for any payer who is not the creator), 09:01:01 | [0xbb43…ca0a](https://celo.blockscout.com/tx/0xbb4303cea749235b31e50c05d2cbe675ae29366629f290fadcdc8de116daca0a) |

All three were checked with `verify:tx` and on celo.blockscout.com (status ok, blocks 84733275–84733303).


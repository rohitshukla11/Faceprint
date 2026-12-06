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

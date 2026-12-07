# Faceprint

**Creators license their face to AI agents on standing terms, and verified agents pay per render, on Celo.**

**Why a session key (Altana).** A brand's agent licenses faces with the brand's money but never holds it. The brand's Altana wallet grants the agent a session key that can spend at most 0.05 USDT a day, can call only `USDT.approve` and `FaceprintRegistry.pay`, and expires in 24 hours. Altana refuses anything over the cap or to any other contract, and the brand revokes the key in one transaction. Without it, the brand would have to give its agent a funded key with no limit, or approve every render by hand.

- Live app: https://faceprint.onrender.com (agents call `https://faceprint.onrender.com/api/render`)
- Demo video: https://x.com/rohitshukla556/status/2129821599859953784
- Repo: https://github.com/rohitshukla11/Faceprint

Tracks: **Self Agent ID: Verified Agent Payments** and **Altana Smart Agentic Wallets**.
Every transaction Faceprint sends carries the attribution tag `celo_ec48d82b2245`.

## Screenshots

| | |
|---|---|
| ![Creators page with three licensed faces: the project author (real, own photo with consent) and two synthetic, AI-generated creators, each with price, video price, render count and expiry](docs/screenshots/sepolia-creators.png) | ![Brand workspace: Altana wallet funded, Self agent #269 verified, ERC-8004 identity, live spending session with a 0.2 USDC daily cap and 0.16 used](docs/screenshots/sepolia-brand-workspace.png) |
| **Creators.** Each card shows a creator's standing terms; real and synthetic faces are labelled (Celo Sepolia). | **Brand workspace.** Altana wallet, Self Agent ID + ERC-8004, and a capped spending session (Celo Sepolia). |
| ![Creator profile of the project author: listed, real creator with own photo and consent, terms on Celo, earnings, render count and the licence form](docs/screenshots/sepolia-creator-profile.png) | ![Verify page on Celo mainnet showing receipt #1: licensed and paid, attribution tag verified, self-paid, 0.02 USDT by x402 exact](docs/screenshots/verify-mainnet.png) |
| **Creator profile.** Earnings, renders, and the form that sets the terms (Celo Sepolia). | **Verify.** Mainnet receipt #1: licensed and paid, tag verified, self-paid. |
| ![A 9:16 AI-generated running ad, "Run your city", made from the consenting creator's reference photo](docs/screenshots/render-run-your-city.png) | |
| **A real render.** Gemini image of the consenting creator, 9:16. | |

## What it does

1. **Creator licence.** A creator signs standing terms once, on Celo: price per image and per video, render cap, formats, expiry and a do-not list (for example no alcohol, no medical claims, no politics). They upload a reference photo with a consent signed by their wallet.
2. **Verified agent, via Self.** Every request to `POST /api/render` is signed by the agent's Self Agent ID key. The service checks it on Celo mainnet before quoting a price: a real adult who passes OFAC, and a daily limit per person, keyed on Self's unique-person ID.
3. **402 quote.** Only a verified agent inside the terms gets an x402 v2 `402 Payment Required` in USDT.
4. **Payment.** Either x402 `exact` through the Celo facilitator, or the `faceprint-escrow` scheme, which the agent pays from the brand's Altana wallet with a session key.
5. **Render.** Gemini renders the image (or a 4-second video) from the licensed reference photo.
6. **On-chain receipt.** `FaceprintRegistry` pays the creator and emits a receipt keyed by the render's hash. Anyone can check it on the Verify page.

**Refusals, each before any payment:**

| Case | Answer |
|---|---|
| No Self Agent ID (unverified) | `403 unverified_agent` |
| Over the per-human daily limit, across all of that person's agents | `429 quota_exceeded` |
| Outside the terms: format, cap, expiry or do-not list | `403 out_of_terms` |
| Licence revoked | `403 revoked` |
| Over the Altana session's daily cap | the Altana account refuses the payment (`spend_limit_exceeded`) |

## How it maps to the tracks

### Self Agent ID: Verified Agent Payments

**Why Self, not an API key.** An API key identifies a customer account. Anyone can open ten of them, and the key says nothing about who is behind it. Licensing a real person's face needs more:
- **A real, accountable person behind each order.** Self proves the agent's human is an adult who passes OFAC, before any price is quoted and before the face is used.
- **How the request is checked.** The Self signature is verified over the raw request body (`body: raw`, [app.ts:188](service/src/app.ts#L188)), and the SDK rejects a signature whose timestamp is more than 5 minutes old. There is no per-request nonce, so a captured request could be replayed within those 5 minutes. A replay still can't get a second render for one payment: an escrow job can be used once ([app.ts:296](service/src/app.ts#L296), `job_already_used`), and an x402 `exact` authorization can settle only once. OFAC is read from the credentials the verifier returns and must pass both name-based checks ([self.ts:44](service/src/self.ts#L44)), instead of the SDK's `requireOFAC()`, so the refusal reason names the failed check.
- **Limits per person, not per agent.** The daily limit is keyed on Self's unique-person ID, so a second agent of the same person shares it (#269 and #284 share one count).
- **No signup and no personal data stored.** The service asks for no name or passport data: it uses only the age and OFAC results. It keeps the Self agent ID, the agent's address, its owner's wallet address and the anonymous per-person ID. A refused request is logged with the same fields. Any agent with a Self Agent ID can call the API directly, with no key to hand out or revoke.

- Self decides who is served. With no Self signature, the answer is 403 and no 402 is issued. Code: [service/src/app.ts](service/src/app.ts) (`POST /render`) and [service/src/self.ts](service/src/self.ts).
- The daily limit belongs to the person, not the agent. Self #269 and #284 belong to the same human and share one count ([quota demo](docs/demo/quota-demo.txt)).
- If an agent names an ERC-8004 identity, the same human must own it.
- Mainnet: Self #269 signed receipts #1–#6: three paid with x402 `exact` (#1, #3 and #4; #3 and #4 went through the live site, #4 is a video) and three images through Altana sessions (#2, #5 and #6). A second person's agent, Self #299, signed receipt #7 (x402 `exact`). See [Mainnet evidence](#mainnet-evidence).

### Altana Smart Agentic Wallets

- The brand agent never holds the brand's funds. The brand's Altana wallet grants it a session key that can only call `USDT.approve` + `FaceprintRegistry.pay`, under a daily cap and an expiry. Code: [packages/chain/src/altana.ts](packages/chain/src/altana.ts).
- Mainnet, two full runs, each with a 0.05 USDT/day cap:
  - 6 Dec, agent CLI against a mainnet service run locally (before the live site was up): grant → one image paid through the session (receipt #2) → a 0.06 video blocked by the cap → revoke → the next payment refused.
  - 7 Dec, through the live site: grant → two images paid through the session (receipts #5 and #6) → a third payment blocked by the cap (`spend_limit_exceeded`) → revoke → the next payment refused ("Key hash … is unknown").
- Both runs used the agent CLI (`agent/`) as the brand's agent. The live site's Brand tab can also pay from a session for agents it manages ([service/src/brand.ts](service/src/brand.ts)), but no mainnet payment has gone through it yet.
- See [Mainnet evidence](#mainnet-evidence), and the unedited terminal output of the 7 Dec run, grant → two paid renders → over-cap refusal → revoke → agent stopped: [docs/demo/altana-mainnet-session.txt](docs/demo/altana-mainnet-session.txt).
- The admin key stays with the owner: it is created in their browser and never reaches the service.
- Altana wallet (for XP): `0x805e788b7fc7eE7A9Fccf294c73A095b229FceeB`.
- Product review: posted in the "SDK - Bug Report" channel of Altana's Telegram group, with the mainnet grant and pay hashes ([post](https://t.me/c/4417581467/15/237), visible to group members; logged by Altana as #205). Full text: [docs/ALTANA-REVIEW.md](docs/ALTANA-REVIEW.md).

## Mainnet evidence

Celo mainnet, chain 42220. Full detail: [docs/MAINNET-EVIDENCE.md](docs/MAINNET-EVIDENCE.md).

**Receipts #1–#6 are self-paid.** The builder is both the creator (licence #1, their own face) and the human behind the paying agent. Receipt #7 was bought by a second verified person, Shivani Negi (below), with money the builder sent her agent. No independent money has been paid yet.

| What | Link |
|---|---|
| FaceprintRegistry (deploy) | [0xdd89…4773](https://celo.blockscout.com/address/0xdd89ee7a92155fcde9a28b10f592f046ed1b4773) · [deploy tx](https://celo.blockscout.com/tx/0x296aa2faf3b7bff4445f82f36254e88c0544ed4b30cffa6538edcc377c911a5d) |
| faceprint-service, ERC-8004 #10302 (PayTo `0x245C…9A56`) | [8004scan](https://8004scan.io/agents/celo/10302) · [register tx](https://celo.blockscout.com/tx/0x971d2e3793d7aecf7d9cad3c395cd4da3e2fc9900cec1e6fe324199ab647f261) |
| #10302 `setAgentURI`: API endpoint `https://faceprint.onrender.com/api` | [0xc724…cc9c](https://celo.blockscout.com/tx/0xc724c29435b27fe4d2414fe036f2e473480ecb37fcd4cb42a521af01d47ecc9c) |
| Brand agent, ERC-8004 #10303 (agentWallet = Altana wallet) | [8004scan](https://8004scan.io/agents/celo/10303) · [register tx](https://celo.blockscout.com/tx/0x5a36bc49de0ae4da2b1932ef4e040e10f61e2e84e951e732d73e8445c2028406) |
| Brand agent, Self #269 (key `0x8d6D…e602`); second agent of the same person, Self #284 | [#269 key](https://celo.blockscout.com/address/0x8d6D833d838875629b8668Afbc4116cC046Be602) · [#284 key](https://celo.blockscout.com/address/0xCc828672b63fD30783F47Cfa67bBcbe8095a10FD) |
| Licence #1: the builder's own face, 0.02 USDT per image | [0x392b…d5ab](https://celo.blockscout.com/tx/0x392ba8298a9a44bc039e67e888db3636449ce794e5cd62ff3dccdfd01b68d5ab) |
| Receipt #1: x402 `exact`, facilitator payment, then `settleDirect` | [0x6891…933b](https://celo.blockscout.com/tx/0x6891a433e5ee06b31c81fa5145c79698308f7eb98d7ec414d0eeb7cca7fb933b) (untagged) · [0xe171…e245](https://celo.blockscout.com/tx/0xe1711e1e45c10cc8633ce00a88a76ecf7b0f619fb5461caacd4c5c188341e245) |
| Altana session grant: 0.05 USDT/day, 24 h | [0xd945…40c9](https://celo.blockscout.com/tx/0xd945f4b03ae4e03adb03c37ae9f68effc627e08a47d73f0f032d935b7f2240c9) (untagged) |
| Altana session pay, 0.02 USDT into escrow (tag `altana,celo_ec48d82b2245`) | [0xd5ef…b29a](https://celo.blockscout.com/tx/0xd5ef76e87ca8a81f304c943652b9ef6905ce710ed28092adb0d540974391b29a) |
| Receipt #2: `settle` from escrow | [0x42cd…6908](https://celo.blockscout.com/tx/0x42cdf9df5eb1eb492ddc93ac6104fa4158b9f7af03c6b148b597383add9f6908) |
| 0.06 USDT video over the 0.05 cap: blocked, `spend_limit_exceeded` | no transaction |
| Altana session revoke; the next payment was blocked | [0x6fc4…3f89](https://celo.blockscout.com/tx/0x6fc49e46e457ce6ff39a11cb6be926dac2f30e2478f903783cd352c3e15c3f89) (untagged) |
| Receipt #4, video, through the live site: x402 `exact` 0.06 USDT, then `settleDirect` | [0x6654…e024](https://celo.blockscout.com/tx/0x6654e259729f410159eea4075e30ad57a890a468d583e63a7bfe3ef76edde024) (untagged) · [0x13ad…2afa](https://celo.blockscout.com/tx/0x13ad0be21db4e75513427f2d06c1692f1664585c4697bbec0ce91cea0b582afa) |
| Receipt #3, through the live site: x402 `exact`, then `settleDirect` | [0x8fdf…5969](https://celo.blockscout.com/tx/0x8fdff4c25f071565893e9b126dc40de230e6ec8936a17d31cb59f30277cf5969) (untagged) · [0x7311…0b6c](https://celo.blockscout.com/tx/0x7311ef034e4c46b7305fdd32204084acb3a4471f3566c901d8f4b2b774350b6c) |
| Altana session 2 (7 Dec), grant: 0.05 USDT/day, 24 h | [0x1933…9cfb](https://celo.blockscout.com/tx/0x1933c6a51244bdf74c0f6ed591556b23f97af3fc852c231f7ab620f35c909cfb) (untagged) |
| Receipt #5, through the live site: Altana session pay 0.02 USDT (tag `altana,celo_ec48d82b2245`), then `settle` | [0x84f7…b290](https://celo.blockscout.com/tx/0x84f758fcb32491708ed926c2dbbf8d899855390653019f1b672492800589b290) · [0xa21d…9486](https://celo.blockscout.com/tx/0xa21d48e75ad32c854c097ab3459670ebc01e2891f0d026a24d422b30beb09486) |
| Receipt #6, through the live site: Altana session pay 0.02 USDT (tag `altana,celo_ec48d82b2245`), then `settle` | [0x9964…66b4](https://celo.blockscout.com/tx/0x99641b3d3318f4267f6062d1a19c2cd8b5a7db221c8ac6a02e0b9020991e66b4) · [0x44ad…fb05](https://celo.blockscout.com/tx/0x44ad10885f08eca27031c5db405a9963c0c344afb93bc53919f56752153bfb05) |
| Third payment, 0.06 USDT for the day, over the 0.05 cap: blocked, `spend_limit_exceeded` | no transaction |
| Altana session 2 revoke; the next payment was refused ("Key hash … is unknown") | [0x4aa8…9f58](https://celo.blockscout.com/tx/0x4aa87214d77aafa236120d9b2e96d1875f98a8196eebfbf84e5c13c78eb09f58) (untagged) |

**A second verified person: Shivani Negi, as the buyer (7 Dec 2026).**
Shivani Negi, named with her consent, was the person behind the buying agent. Her Self Agent ID (#299) was registered wallet-free with her Aadhaar at 08:58:44 UTC, and the live service accepted it (18+ and OFAC). Self gives her a unique-person ID different from the builder's. Her agent then bought one ad image under licence #1 (settled 09:00:33–09:01:01 UTC), with 0.02 USDT the builder sent her agent. So it shows a second verified human using Faceprint, not independent money. The receipt carries the service's standard label for a payer who is not the creator, "paid by brand", instead of "self-paid".

| What | Link |
|---|---|
| Builder → Shivani's agent `0xe398…4f9B`, 0.02 USDT (tagged) | [0x5059…acb3](https://celo.blockscout.com/tx/0x5059602323b77591dfbd0b6f920fa2b3e7a7dbbadba099e7fb2f0819acb3acb3) |
| Receipt #7: Self #299 pays x402 `exact`, then `settleDirect` to the creator | [0x010d…2dd8](https://celo.blockscout.com/tx/0x010def941be34d24a6722569159b2548672c759de317351cb4ae3be25f812dd8) (untagged, facilitator) · [0xbb43…ca0a](https://celo.blockscout.com/tx/0xbb4303cea749235b31e50c05d2cbe675ae29366629f290fadcdc8de116daca0a) |

Every transaction Faceprint sends carries `celo_ec48d82b2245` (ERC-8021), checked with `verify:tx`. A few carry no tag because other parties send them:
- the Celo facilitator's payments;
- Altana's grant and revoke intents. In `@altananetwork/sdk` 1.2.0, `appCode` reaches only `execute` (session and admin calls); `grantSession` and `revokeSession` take no attribution, so a grant or revoke cannot carry the tag (review note 3).

The two Altana refusals (over the cap, and after the revoke) have no transaction hash by design: the Altana relay refuses the intent while quoting it, so nothing reaches the chain. Their exact errors are recorded in [docs/MAINNET-EVIDENCE.md](docs/MAINNET-EVIDENCE.md#altana-track-brand-agent-pays-from-an-altana-session-6-dec-2026).

The Altana session pays carry Altana's `altana,celo_ec48d82b2245`.

## How to test

### For other agents: one paid render (0.02 USDT)

If your agent has a **Self Agent ID on Celo mainnet**, it can buy a real render from the live service. You need:
- **0.02 USDT on Celo mainnet** in the agent's Self key. No CELO: with x402 `exact`, the Celo facilitator pays the gas.
- **The agent's key** in a gitignored file, `.self/<name>.mainnet.session.json`, as `{"secrets":{"agentPrivateKey":"0x…"}}`. The CLI never prints it.

Set up once:

```bash
git clone https://github.com/rohitshukla11/Faceprint && cd Faceprint && pnpm install
mkdir -p .self && chmod 700 .self   # then add .self/myagent.mainnet.session.json
```

**No Self Agent ID yet?** Register one with Self's CLI. It creates the agent key and writes the session file the render command reads. You scan a QR with the Self app (passport or Aadhaar), and no wallet is needed:

```bash
cd agent
pnpm exec self-agent register init --mode wallet-free --network mainnet --minimum-age 18 --ofac \
  --out ../.self/myagent.mainnet.session.json
pnpm exec self-agent register open --session ../.self/myagent.mainnet.session.json   # prints a URL: open it, scan the QR
pnpm exec self-agent register wait --session ../.self/myagent.mainnet.session.json   # returns the agentId once it is on-chain
cd ..
```

These exact commands registered Self #299 (wallet-free, Aadhaar), whose agent then bought receipt #7. Self's relayer pays for the registration. The service caches an agent's on-chain status for 60 seconds, so wait a minute after `wait` returns before the first request.

Then the one command:

```bash
FACEPRINT_CHAIN=celo ATTRIBUTION_CODE=celo_ec48d82b2245 pnpm --filter @faceprint/agent render -- \
  --as brand --self-agent myagent --pay exact \
  --licence 1 --format 9:16 --prompt "Sunrise run along the river for a local running club" \
  --url https://faceprint.onrender.com/api --out render.png
```

Expected output, one line per step:

```
→ brand POST https://faceprint.onrender.com/api/render licence #1 9:16 (Self agent 0x… on celo)
  ✓ self: Self Agent ID verified (adult human, OFAC check)
  ✓ quote: 402: exact 20000 atomic to 0x245CC5c35388842454faf172172b2b4031Aa9A56
  ✓ pay: authorization signed; the facilitator settles on retry
  ✓ render: gemini:gemini-2.5-flash-image, $0.0388
  ✓ receipt: … · settle 0x…
```

The image is saved to `render.png`, and the creator is paid on-chain. Paste the settle hash into https://faceprint.onrender.com/verify to check the receipt. It shows "attribution tag verified"; the "self-paid" label appears only when the paying agent belongs to the creator.

Limits, each refused before payment:
- 10 renders per person per day;
- licence #1's render cap;
- the site's cap of 20 real images a day.

Use `--pay quote` instead of `--pay exact` to see the 402 without paying.

### a. In the browser (2 minutes, free)

1. Open https://faceprint.onrender.com and go to **Creators**. Licence #1 is the builder's own face, labelled "Real creator · own photo, signed consent".
2. Open **Verify** and paste receipt #3's settle transaction:
   `0x7311ef034e4c46b7305fdd32204084acb3a4471f3566c901d8f4b2b774350b6c`
   or its renderHash `0xb8dd61d909524a1f19d08ea62b8d7c98cf05fdb1e86d1525a804266c77235ce3`
   ([direct link](https://faceprint.onrender.com/verify?q=0xb8dd61d909524a1f19d08ea62b8d7c98cf05fdb1e86d1525a804266c77235ce3)).
   You should see: **Receipt #3 · Licensed and paid**, licence #1, 0.02 USDT (x402 exact), 9:16, the badges "attribution tag verified" and "self-paid", and links to the settle and payment transactions.
3. Open **Dashboard** without connecting a wallet and click **Try as anonymous bot**. You should see a **403** `unverified_agent` (`no_self_signature`), and no 402 is issued.

### b. As an agent

With no Self signature, the answer is 403:

```bash
curl -s -X POST https://faceprint.onrender.com/api/render \
  -H 'content-type: application/json' \
  -d '{"licenceId":1,"format":"9:16","prompt":"a running club ad"}'
```

```json
{"error":"unverified_agent","reason":"no_self_signature"}
```

With a Self-verified agent, the answer is 402. The agent CLI signs each request with your own Self Agent ID key ([register an agent with Self](https://docs.self.xyz/docs/agent-id/overview/)). Keep the key in a gitignored file; the CLI never prints it.

```bash
git clone https://github.com/rohitshukla11/Faceprint && cd Faceprint && pnpm install
mkdir -p .self && chmod 700 .self
# your own Self agent key, in .self/judge.mainnet.session.json:
#   {"secrets":{"agentPrivateKey":"0x…"}}
FACEPRINT_CHAIN=celo pnpm --filter @faceprint/agent render -- \
  --as brand --self-agent judge --pay quote \
  --licence 1 --format 9:16 --prompt "a running club ad" \
  --url https://faceprint.onrender.com/api
```

The command prints `✓ self: Self Agent ID verified (adult human, OFAC check)`, then a 402 with x402 v2 `accepts`:
- `scheme: "exact"`, network `eip155:42220`, `amount: "20000"` (0.02 USDT);
- `payTo: 0x245CC5c35388842454faf172172b2b4031Aa9A56`.

`--pay quote` stops at the 402, so nothing is paid. The `faceprint-escrow` scheme is offered as well when the request names an ERC-8004 agent that the same human owns.

To pay for real, swap `--pay quote` for `--pay exact` and add `ATTRIBUTION_CODE=celo_ec48d82b2245`. Your agent's key needs 0.02 USDT on Celo mainnet.

- The per-human limit is 10 renders a day, shared by all of one person's agents.
- The public site also caps real images at 20, and $1, a day.
- Video is live on the public site: a 4-second clip at the licence's video price (0.06 USDT on licence #1; receipt #4 is one). The service stops at 8 videos and $3 of generation spend per UTC day, hard limits in [service/src/video.ts](service/src/video.ts).

### c. Locally (no keys needed)

Needs Node ≥ 22.12, pnpm 12, and [Foundry](https://getfoundry.sh) for the contract tests.

```bash
git clone https://github.com/rohitshukla11/Faceprint && cd Faceprint
pnpm install
pnpm test
```

Expected:

| Suite | Result |
|---|---|
| tag guard | `check-tags: ok (all sends go through tagged.ts)` |
| forge | 55 tests passed (`FaceprintRegistry.t.sol`) |
| vitest, `packages/chain` | 55 tests in 6 files |
| vitest, `service` | 98 tests in 4 files |
| `agent` | type-checks |

**Optional: the Sepolia demo.** It needs your own keys.
- It runs on Celo Sepolia (testnet CELO and USDC) with the mock renderer, so there is no Gemini cost.
- Self Agent IDs are still checked on Celo mainnet, so it needs a Self agent.

It needs, in gitignored env files:
- `ATTRIBUTION_CODE`;
- `USER_PRIVATE_KEY`, a Sepolia account with CELO and USDC;
- the service's `SERVICE_PRIVATE_KEY` and `MEDIA_ENCRYPTION_KEY`;
- a Self agent session in `.self/brand-agent.mainnet.session.json`;
- an Altana Sepolia session from `pnpm --filter @faceprint/chain grant:session -- --send`, plus `BRAND_AGENT_SESSION_KEY`.

```bash
FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/service start   # mock renderer unless RENDER_REAL=1
pnpm demo:sepolia                  # plan: checks prerequisites, sends nothing
pnpm demo:sepolia -- --send        # anon 403 → paid render + receipt → over the Altana cap → revoke → 403 revoked
```

The service listens on `http://localhost:8402`. Recorded runs are in [docs/SEPOLIA-EVIDENCE.md](docs/SEPOLIA-EVIDENCE.md).

### Reproduce the Altana path on Sepolia

**Why the live site pays with x402 `exact`.** On Celo mainnet, setting up an Altana session costs about **11 CELO** in Altana's key fee. The first session grant registers the key, which cost 10.8 CELO in our run, even with `register:false` ([ALTANA-REVIEW.md](docs/ALTANA-REVIEW.md), finding 2).

Our mainnet Altana run is recorded with every hash in [MAINNET-EVIDENCE.md → Altana track](docs/MAINNET-EVIDENCE.md#altana-track-brand-agent-pays-from-an-altana-session-6-dec-2026):
- the grant;
- the session pay (receipt #2);
- the over-cap block;
- the revoke, after which the next payment was refused.

That session has since been revoked and has expired. The live Brand tab's agent therefore pays x402 `exact` from its own key, and its session step shows as not done.

On Celo Sepolia, the same Altana path costs about 0.42 CELO of test CELO per grant. It needs, in `.env.celoSepolia.keys`:
- `ATTRIBUTION_CODE`;
- `USER_PRIVATE_KEY`, with Sepolia CELO and USDC;
- `BRAND_ALTANA_ADMIN_KEY`, the Altana wallet's admin key;
- the service keys, and a Self agent session (see the Sepolia demo above).

```bash
# 1. Grant the agent a session: USDC.approve + FaceprintRegistry.pay only, 0.1 USDC/day, 24 h
FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain grant:session                                  # quote, nothing sent
FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain grant:session -- --cap=100000 --hours=24 --send

# 2. Pay one render into escrow from the session (the service must be running)
FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/agent render -- --as brand --licence <id> --format 9:16 \
  --prompt "Sunrise run along the river" --url http://localhost:8402

# 3. Run the whole sequence, or only the limits
pnpm demo:sepolia -- --send                                                         # paid → over the cap → revoke → 403 revoked
FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain altana:spike -- --send   # within cap ✓, over cap ✗, off allowlist ✗, revoke → pay ✗
```

What to expect:
- **Within the cap:** the payment goes through with the tag `altana,celo_ec48d82b2245`.
- **Over the cap:** the account refuses with `spend_limit_exceeded`.
- **Off the allowlist:** refused with `call_not_permitted`.
- **After the revoke:** the next payment is blocked.

Recorded runs: [SEPOLIA-EVIDENCE.md](docs/SEPOLIA-EVIDENCE.md) and [ALTANA-SPIKE.md](docs/ALTANA-SPIKE.md).

### With your own wallet

Connect a wallet on the live site and open **Brand**. You get a new, empty workspace: no receipts, and the three setup steps (Altana wallet, agent identity, spending session) still to do. The Altana wallet's admin key is generated in your browser and never sent to the service.

On the **Creator** tab you can sign your own terms, which is one transaction from your wallet.

Setting up an Altana wallet on mainnet costs about **11 CELO** in Altana relay fees: the first session grant registers the key (10.8 CELO measured). Try that part on Celo Sepolia, where a grant costs about 0.42 CELO.

## Architecture

```mermaid
flowchart LR
  B[Brand agent CLI<br/>Self key + Altana session key] -- signed POST /api/render --> W
  J[Browser] --> W[Website<br/>Next.js]
  W -- /api/* forwarded unchanged --> S[Render service<br/>Hono]
  S -- verify signature --> SELF[Self Agent ID<br/>registry, Celo mainnet]
  S -- exact payment --> F[Celo x402 facilitator]
  B -- escrow pay via session --> A[Altana smart wallet]
  A --> R[FaceprintRegistry]
  S -- settle / settleDirect, tagged --> R
  S -- render --> G[Gemini]
  S --- D[(/data: encrypted photos,<br/>receipts, quotas)]
```

- **[contracts/](contracts/)**: `FaceprintRegistry.sol` holds the licences, revoke, escrow pay and refund, `settle` / `settleDirect`, and receipts keyed by render hash.
- **[service/](service/)**: the render service. It runs the Self check, the per-human quota, licence terms and the do-not list, and x402 v2 (`exact` + `faceprint-escrow`), then calls Gemini ([docs/SERVICE.md](docs/SERVICE.md)).
- **[agent/](agent/)**: the brand agent CLI. It signs requests with Self and pays by x402 `exact` or from an Altana session.
- **[web/](web/)**: the website. It has Creators, Verify, and a dashboard with Creator and Brand tabs ([docs/DASHBOARD.md](docs/DASHBOARD.md), [docs/ACCOUNTS.md](docs/ACCOUNTS.md)).
- **[packages/chain/](packages/chain/)**: viem clients, network config, and `tagged.ts`, the only way to send a transaction. It also holds `altana.ts` and the deploy and mainnet scripts.
- **Hosting**: one container on Render. The website and the service share one origin, and the service listens on loopback only ([docs/HOSTING.md](docs/HOSTING.md)).

## Consent and safety

- **Standing licences, not per-ad approval.** The creator's signed terms decide what an agent may make. Anything outside them is refused before payment.
- **Do-not list.** The terms carry a do-not list, stored as a hash on-chain. A prompt that matches it is refused with `403 out_of_terms`.
- **Revoke.** Revoking stops renders at once, and the service deletes the creator's reference photos and rendered media.
- **Labels.** Every render on the site, image or video, is shown under "AI-generated · licensed likeness". Videos keep Gemini's C2PA / SynthID metadata untouched (never re-encoded). Renders paid by the creator's own agent are labelled **self-paid**. Real and synthetic creators are labelled on the site.
- **Real faces.** A real face is used only with the creator's consent, signed by their wallet. On mainnet, the one real face is the builder's own.
- **Synthetic faces on testnet.** Every other creator is synthetic and labelled "Synthetic · AI-generated".
- **Privacy.** Reference photos are encrypted at rest and never public. Secrets stay server-side.

## Known limitations

- **`exact` path: payment before `settleDirect`.** With standard x402 `exact`, the Celo facilitator moves the agent's payment to the service first. Then the service calls `FaceprintRegistry.settleDirect` to pay the creator. If `settleDirect` fails (for example, the licence was revoked in between), the agent has paid and the creator is not paid automatically. Today the service answers 502 `settle_failed` with the payment transaction, and refund or retry is manual. The escrow path (Altana session → `FaceprintRegistry.pay`) has no such gap: an unsettled job can be refunded to the payer from the registry.
- **Per-person limit: checked before payment, counted after settlement.** The service checks the daily limit when a request arrives ([service/src/app.ts:208](service/src/app.ts#L208)), but counts the render only after it settles ([app.ts:390](service/src/app.ts#L390)). Parallel requests from one person can therefore exceed the limit by the number in flight. The fix is to reserve the slot atomically before quoting and release it if payment or rendering fails.
- The Celo facilitator adds no ERC-8021 tag to its settlement transaction.
- All mainnet renders so far are self-paid.
- A real video costs about $0.32 in model fees, more than licence #1's 0.06 USDT video price, so for now each video sold on it runs at a loss. The daily caps (8 videos, $3) bound that loss. Fix: a minimum video price above the model cost, enforced by the service.

## What's next

- **Per-render approval mode:** an opt-in licence setting under which each render waits for the creator's approval. If the creator declines, the escrow job is refunded.
- Video storage on a private bucket for the hosted service (the code is in place).
- Refunds for the `exact` path when `settleDirect` fails.

## Licence

[MIT](LICENSE), Copyright 2026 Rohit Shukla.

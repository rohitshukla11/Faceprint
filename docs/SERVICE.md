# Render service

`POST /render {licenceId, format: "9:16"|"1:1"|"16:9", prompt}`. Discovery for
other agents: `GET /.well-known/faceprint.json`. Health: `GET /health`.

## What a request goes through

| # | Check | Refusal |
|---|---|---|
| 1 | **Self Agent ID**: `SelfAgentVerifier` on `SELF_CHAIN` (default **Celo mainnet**, real documents; payments can still settle on Sepolia), `requireAge(18)`, credentials included. The service also refuses when credentials cannot be read (the SDK lets that through) and runs its own name-based OFAC check (`ofac[1]` name+DOB and `ofac[2]` name+YOB must pass). | 403 `{error:"unverified_agent", reason}` |
| 2 | **Identity binding** (only when the agent sends `x-faceprint-agent-id`): the header names the agent's ERC-8004 id; its owner must be the same human as the Self agent (registry `ownerOf`). Its `agentWallet` is who pays escrow. | 403 `agent_identity_mismatch` |
| 3 | **Per-human quota**: keyed on Self's unique-person ID (the nullifier from the passport proof, scoped to Self Agent ID), not on the agent or on a wallet. Every agent the same person registers carries the same nullifier, so they all share one count. `QUOTA_PER_HUMAN_PER_DAY`, default 10 renders per UTC day. | 429 `quota_exceeded` |
| 4 | **Licence**: `renderStatus(licenceId, format)` on the registry. | 404 `not_found`, 403 `revoked` / `expired` / `out_of_terms` (`render_cap_reached`, `format_not_allowed`) |
| 5 | **Do-not list**: the licence's `doNotListURI` (data:, https or ipfs) is fetched and checked against its on-chain keccak256, then the prompt is matched by category and keyword (whole words, case-insensitive). A list that cannot be fetched or does not match its hash fails closed. | 403 `out_of_terms` (`do_not_list` with the matched terms, `do_not_list_unverifiable`) |
| 6 | **Payment** (x402 v2; see below). | 402 with `PAYMENT-REQUIRED`, or 402/403/409 `escrow_invalid` / `payment_invalid` / `payer_not_bound` |
| 7 | **Render**: pluggable; mock by default. | 429 `render_capacity`, 502 `render_failed` |

Every refusal is logged to the console and to the `refusals` stream (`DATA_DIR/refusals.jsonl` or Upstash).

## Payment: two schemes in one 402

- **`exact`**: x402 v2 through the Celo facilitator
  (`api.x402.sepolia.celo.org`, API key `X402_FACILITATOR_API_KEY`), with the
  builder-code extension declared (`celo_ec48d82b2245`). The agent pays the
  service, and after rendering the service pays the creator with
  `FaceprintRegistry.settleDirect`. It is only offered when the licence is priced
  in the network's x402 token, and the payer must be the agent's `agentWallet`,
  its Self key or its human.
- **`faceprint-escrow`**: the 402 carries a `jobId` bound to the Self agent,
  ERC-8004 id, licence, format, amount, prompt hash and a 10-minute expiry, plus
  the registry address. The agent pays `registry.pay(licenceId, jobId, amount,
  format)` from its Altana wallet (session key: approve + pay only, daily cap),
  then retries with `PAYMENT-SIGNATURE: {jobId, txHash}`. The service reads the
  `JobPaid` event (jobId, amount, licence, format, payer == the agent's ERC-8004
  `agentWallet`, paid before expiry, job still open, not used before), renders,
  then calls `settle(jobId, renderHash, promptHash)`.

The receipt: `{txHash, paymentTx, scheme, licenceId, amount, token, format,
renderHash = keccak256(image bytes), promptHash = keccak256(prompt), label:
"self-paid" | "paid by brand", payer, creator, selfAgentId, erc8004AgentId,
renderer}`. The label is derived off-chain ([ACCOUNTS.md](ACCOUNTS.md)).

## Renderer

`MockRenderer` (default) draws a deterministic SVG placeholder marked
"SYNTHETIC: not a real person"; it costs nothing. `GeminiRenderer`
(`gemini-2.5-flash-image`) runs only with `RENDER_REAL=1` and `GEMINI_API_KEY`,
with a persisted daily cap that cannot be set above 20 images or $1 a day, and
always prompts for a synthetic adult who does not exist. It has not been turned
on: it needs the user's "confirm" before the first billable call.

## Video (`media: "video"`)

A video is a 4-second, 720p, 9:16 clip made by Google Gemini Omni Flash
(`VIDEO_MODEL`, default `gemini-omni-1.2-flash`) in one synchronous call
(Interactions API, `image_to_video`, aborted after 90 s, no polling).

1. The licensed image is rendered first, through every check above.
2. That **generated ad image** is the clip's first frame. The creator's
   reference photos are never sent to the video model.
3. `renderHash = keccak256(MP4 bytes)`; `promptHash` and the format are kept.
   The receipt says `media: "video"`, `contentLabel: "AI-generated · licensed
   likeness"`, `firstFrameHash`, the model and the measured cost. The clip is
   stored byte for byte, so Omni's C2PA and SynthID metadata are untouched.

**Terms.** Video is not a format bit on-chain: the registry knows aspect ratios
only, and a new bit would need a redeploy. The licence data document (the JSON
already hashed on-chain with the do-not list) carries
`video: {allowed, multiplier}`. A document without it forbids video, so existing
licences keep their exact bytes and hashes. Video price = `pricePerRender ×
multiplier` (default 3×). `pay` and `settleDirect` accept it because they only
check `amount >= pricePerRender`, and both x402 schemes quote it.

**When the model refuses** (for example a real-face filter), nothing is settled
for the video. The response is a new 402 offering a **motion preview**: a slow
push-in on the licensed image, made locally with `ffmpeg-static` and labelled
"Motion preview, not AI video". It costs the image price only; the client
retries with `{previewId}`. An escrow job paid for the video is refunded.

**On error or timeout**, the response is 502 `video_failed` with `charged: false`:
- **exact:** the authorization is never settled, so nothing moves.
- **escrow:** the job is queued for `FaceprintRegistry.refund(jobId)`, which the
  service calls once the registry allows it (`REFUND_DELAY`, 30 min). The payer
  may call it too.

**Caps.** Persisted per UTC day: at most 8 billable videos, and at most $3 of
total generation spend (images and videos together). The service checks them
before quoting, and stops at the cap.

**Storage.** Videos never go in Upstash.
- **Locally:** `DATA_DIR/videos` (outside the repo, mode 0700), served by
  `GET /video/:token` with 5-minute HMAC links.
- **Hosted:** `VIDEO_STORE=r2` uses a private Cloudflare R2 bucket
  (`R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`).
  Its free tier is 10 GB-month, 1M writes and 10M reads a month, with no egress
  fee. Every upload, read and delete uses a SigV4 presigned URL; read links last
  5 minutes.
- **Rendered images** are kept the same way (`DATA_DIR/images`, `GET /image/:token`,
  or `images/` in the R2 bucket), byte for byte as the model returned them, so the
  brand's receipts can show them. For a video, its first frame is kept under the
  video's renderHash and used as the poster.
- **On revoke:** the licence's videos and rendered images are deleted with its
  reference photos, and their links stop working.

**Real calls.** Only with `VIDEO_REAL=1` and `GEMINI_API_KEY`; otherwise a local
ffmpeg stand-in (`mock-video`) is used. The list price is $12 per 1M output
tokens, about 5,792 tokens per second at 720p, so about $0.07 per second or
$0.28 per clip. Cost is measured from the response's usage when present.

## Run

```bash
FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/service start       # :8402
pnpm --filter @faceprint/service test                                     # every refusal path
pnpm --filter @faceprint/chain grant:session -- --send                    # brand agent's Altana session (0.1 USDC/day: one image + one video)
pnpm --filter @faceprint/agent render -- --as brand --licence N --format 9:16 --prompt "9:16 ad: the creator running along a riverside path at sunrise, motion, bright morning light, tagline 'Run your city'"
pnpm demo:sepolia -- --send   # anon refused → brand agent paid + receipt → over cap blocked → revoke → refused
```

Environment: `SERVICE_PRIVATE_KEY`, `ATTRIBUTION_CODE`; optional
`SELF_CHAIN` (`celo` default, or `celoSepolia`), `FACEPRINT_REGISTRY` (else `deployments/`), `PUBLIC_URL`, `PORT`, `DATA_DIR`,
`QUOTA_PER_HUMAN_PER_DAY`, `ESCROW_QUOTE_TTL_SECONDS`,
`X402_FACILITATOR_API_KEY`, `UPSTASH_REDIS_REST_URL` / `_TOKEN`.

## Docker

```bash
docker build -f service/Dockerfile -t faceprint-service .
docker run -p 8402:8402 --env-file service.env -v faceprint-data:/data faceprint-service
```

No secrets are in the image (`.dockerignore` drops `.env*`, `.self/`,
`.agent/`); keys come from the environment at run time.

## Hosting for Sunday (proposal, not deployed)

Other teams' agents need a public HTTPS URL that stays up through judging.

1. **Recommended: Render free web service + Upstash Redis free.** Render builds
   `service/Dockerfile` straight from the GitHub repo and gives an
   `*.onrender.com` HTTPS URL. Free instances spin down after 15 minutes idle
   and take about a minute to wake, and their disk is ephemeral, so state
   (quotas, escrow quotes, used jobs, refusal logs) goes to Upstash through
   `UPSTASH_REDIS_REST_URL/TOKEN`. Upstash free is 256 MB and 500K commands a
   month, far more than a demo needs. The cold start is the cost: callers
   should retry once, and the README for other teams says so.
2. **Fallback: Cloudflare quick tunnel from the Mac** (`cloudflared tunnel --url
   http://localhost:8402`): no account, no cold start, file store on disk. It
   lasts only while the Mac is awake and online, and the URL changes on every
   restart.
3. Not chosen: Koyeb's free instance (one service, scales to zero after an
   hour), because its 2026 signup terms are unclear (reports of a card hold).

Either way, the service key on the host is the platform `SERVICE_PRIVATE_KEY`
for Sepolia only, set as a host secret. Setting up a host account and putting the
key there is the user's step.

## Demo run: 5 Dec 2026, Celo Sepolia (`pnpm demo:sepolia -- --send`)

Self Agent IDs on Celo mainnet (brand agent: Self #269, real document, owner
`0x6834…10f2`, cross-linked from ERC-8004 #1231 on Sepolia,
[link tx](https://celo-sepolia.blockscout.com/tx/0x954379c7a8b099e6fa5959c93ddc094d4ff57ade4d09560b5113bfe90a1bb812)).
Money on Sepolia. Brand agent session granted from the account's Altana wallet,
cap 0.03 USDC/day ([grant](https://celo-sepolia.blockscout.com/tx/0x24923dc0a6d705a9ca227f36d6efb445923febf781062cfab84ba1c9ee6cee5b)).

| Step | Result | Evidence |
|---|---|---|
| 0. Creator registers licence #3 (0.02 USDC, do-not list: alcohol, gambling, minors, politics) | ok, tagged | [tx](https://celo-sepolia.blockscout.com/tx/0x820303a7d45fdc7ce2f5d251dd62210ba233926a22ee6c6e22dc07a8540fe2b1) |
| 1. anon-bot, no Self Agent ID | 403 `unverified_agent` / `no_self_signature` | refusal log |
| 2. brand agent: 402 → escrow pay from Altana wallet → render → settle | 200, receipt label **self-paid** (the creator's own account owns the agent) | pay, tag `altana,celo_ec48d82b2245`: [tx](https://celo-sepolia.blockscout.com/tx/0xdb9e2bd4eed840b952a7243ca29e458a4e20b9b38c54d466ada4bc78ecffdb60); settle, tag `celo_ec48d82b2245`: [tx](https://celo-sepolia.blockscout.com/tx/0x2dff279839fa37c35503f5e67f0b62c6798c3752a77c51846512dfde0488a747) |
| 3. brand agent again | blocked by the account contract: `spend_limit_exceeded` (0.02 spent + 0.02 > 0.03/day) | no tx |
| 4. Creator revokes licence #3; brand agent again | 403 `revoked` | [revoke](https://celo-sepolia.blockscout.com/tx/0x6763a2a65ced138bb8bcb162dc60e8d2191f445f1c609b81d1d047ff6a35d0bf) |

Renderer: mock (synthetic placeholder, no cost).

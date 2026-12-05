# Reference: designs from Likeness (likeness-near) worth rebuilding on Celo

Source: a read-only design read of the local `likeness-near` repo (NEAR
contract in Rust + Next.js app), 5 Dec 2026. Nothing was copied. This file
records **designs** in prose. All Faceprint code is written fresh from these
notes.

Three things readers might expect **do not exist** in likeness-near, so
Faceprint designs them from scratch:

- There is **no prompt hash**: prompts are stored as plain text off-chain.
- There is **no auto-approve**: every licence and every ad needs a creator
  transaction.
- There is **no per-creator do-not list**: allowed uses are a fixed enum, and
  banned uses are platform-wide.

---

## 1. Agent request flow

**Likeness (NEAR).**
- **Setup.** A brand deposits NEAR into escrow, sets a per-render maximum and
  a total budget, and adds a NEAR *function-call key* for its agent. The key
  can call only two contract methods, cannot attach value, has a small gas
  allowance, and is killed with one DeleteKey.
- **Find.** The brief is screened (keywords, then an LLM that fails closed).
  A pure rule filter drops creators who are paused, whose allowed use doesn't
  match, whose days or render cap are too small, or whose price is over the
  brand's limit. Results are sorted cheapest first. An LLM re-ranks them from
  text only (never images), and its output is schema-checked; on any failure
  the list falls back to cheapest first.
- **Request.** Chain state is re-read just before acting (never trust a cached
  shortlist). The agent key calls `request_licence`, which fixes the price and
  reserves escrow.
- **Approve and render.** The creator approves, which mints a non-transferable
  licence NFT. The server renders, safety-screens the output, then calls
  `submit_render(sha256)`, which reserves the price. The creator re-hashes
  the file in the browser and approves; approval pays.

**Celo mapping.**
- **Agent capability.** The function-call key becomes an **Altana session
  key**: spend cap, contract/function allowlist (FaceprintRegistry and the
  payment token only), expiry, revocable in one tx. The cap is enforced by
  the wallet, not by our server.
- **Agent identity.** The brand agent signs every HTTP request with its
  **Self Agent ID** key. The render service verifies the signature and gets
  `agentId` plus the human `nullifier`, so per-human limits work across
  agents.
- **Payment.** Escrow and reservation become **x402**: the service answers
  `402` with price, token and payee, the agent pays, and the service renders
  and settles.

**What changes.**
- **Consent model.** Per-ad creator approval moves to **standing consent**:
  the creator pre-sets price, cap, formats, do-not list and expiry on-chain,
  and any verified agent can render within those terms.
  - This is the core product change, and it is what makes an agent economy
    possible. Revocation stays instant.
  - Optional later: a creator review window before payout.
- **No escrow in the contract.** `FaceprintRegistry.settle` pulls the token
  from the service and pays the creator in the same call. The registry never
  holds funds (tested).
- **Multi-tenant.** Likeness had one server-held agent key. Faceprint has
  each brand's own Altana wallet and session key.
- **Gaps to avoid repeating.** Pending requests never timed out, and capture
  proof was optional.

## 2. Revoke-before-payment

**Likeness.**
- **The gate.** Payment happens only in the creator's `approve_render`,
  which re-checks that the licence is active and unexpired.
- **Revoke.** `revoke_licence` releases every pending reservation and flips
  the state in one tx, so no approve can follow a revoke.
- **Expiry.** It is computed on read, and anyone can sweep expired
  reservations.
- **Off-chain.** There is a pre-check before billed AI work, but the contract
  is the final gate.
- **Weakness.** A media file marked public stayed public, and cached, after
  the licence was revoked.

**Celo mapping.**
- **Same tx.** `settle()` re-checks revoked, expired, cap and format in the
  same transaction that moves the money, so a revoke mined first always
  wins.
  - Test `test_settle_revertsAfterRevoke`.
  - `revoke()` is creator-only, instant and final.
- **Pre-check.** `isRenderable(licenceId, format)` and `renderStatus()` (the
  reason code) are the service's check **before** any billed generation.
- **Revoke race.**
  - The service checks consent before rendering and before taking the x402
    payment.
  - If `settle` then reverts because of a revoke mined between the check and
    settle, the service must refund or void the x402 payment and discard the
    render.
  - Design the service so payment capture happens **after** a successful
    pre-check, and the render is released only after `settle` succeeds.

**What changes.**
- **No reservations to release:** there is no escrow.
- **Never cache public media.** Serve a rendered file only after checking its
  receipt, and re-check the licence on every request, or purge on the
  `LicenceRevoked` event.

## 3. Prompt and render hashes

**Likeness.**
- **Render hash.** The render hash is SHA-256 of the **exact final bytes**,
  computed once. The same value is used as the storage key, the media URL,
  and the on-chain receipt key. It is unique globally, so a file can't be
  paid twice.
- **Where it is verified.** In the creator's browser before approving, on
  the Verify page, and by a static verifier.
- **Prompt.** Not hashed.
- **Terms hash.** It used a NEAR-specific encoding and nothing ever checked
  it.

**Celo mapping.**
- **Render hash.**
  - `renderHash` = sha256 of the final bytes, as a `bytes32`.
  - `receiptOfRender[renderHash]` gives global uniqueness. Test
    `test_settle_revertsOnDuplicateRenderAcrossLicences`.
  - `receiptByRender()` serves the Verify page.
- **Prompt hash (new).**
  - `promptHash` = keccak256 of a canonical JSON record (sorted keys, UTF-8)
    holding: licenceId, format, the brief, the final prompt template version
    and its fill-ins, the model id, the agentId, and a nonce.
  - Store the JSON off-chain. Emit its hash on-chain (see open question in
    RESEARCH.md: add `promptHash` to `settle`/the receipt).
- **Terms.** Terms are plain on-chain fields. The do-not-list document is
  bound by `doNotListHash` (keccak256 of the exact document bytes), and that
  hash can be checked.

## 4. Receipts

**Likeness.**
- **On-chain receipt.** Keyed by sha256: licence, amount, safety verdict,
  status (Reserved, Approved, Rejected or Released), and timestamps.
- **Licence NFT.** Non-transferable, with an on-chain SVG whose status badge
  is computed when read.
- **Off-chain.** A render row holds prompt, provenance and tx hashes, plus an
  activity log of each agent step.
- **Gap.** `decision_tx` was never written.

**Celo mapping.**
- **On-chain receipt.** `Receipt {licenceId, payer, amount, renderHash,
  timestamp}`.
- **Event.** `RenderSettled` carries everything an indexer needs: receipt,
  licence, payer, service, creator, token, amount, renderHash and format.
- **Linked records.**
  - The x402 payment response (tx hash) is stored next to the receipt id
    off-chain.
  - The agent's Self `agentId` and ERC-8004 id go in the off-chain record.
    They can feed ERC-8004 reputation later.
- **Tags.** Every Faceprint tx carries the ERC-8021 attribution suffix.

**What changes.**
- **No NFT for now.** The event log plus a view are enough for the
  hackathon. A soulbound licence token is optional later.
- **No receipt status machine,** because there is no per-ad approval.

## 5. Do-not-list compliance check

**Likeness.**
- **Platform banned uses** (political, adult, minors, impersonation,
  deception) are checked in two layers:
  - word-boundary keyword rules, always first;
  - then an LLM screen with a strict JSON schema, validated in code.
  - Any error or off-schema answer means **refused**.
- **When it runs.** On the brief and on agent-written scene text, before any
  chain action.
- **Output screen.** It checks for no face, an apparent minor, sexualised
  content, or more than one face. It fails closed.
- **Identity matching** was removed after a false positive. Only the creator
  confirms identity.

**Celo mapping.**
- **Per-creator do-not list (new).**
  - A creator writes a short do-not list (categories plus free text). It is
    stored off-chain at `doNotListURI`, with `doNotListHash` on-chain.
  - The service fetches the document and checks its hash against the chain;
    a mismatch means refuse.
  - It then runs keyword rules followed by a fail-closed LLM screen of the
    brief **against the platform rules plus that creator's list**.
- **Fail-closed rules carried over.** The output safety screen stays the
  same: the LLM never decides identity or payment.

**What changes.**
- **The creator's own list** is a first-class field.
- **The check runs before the 402 is issued,** so a non-compliant brief never
  costs the brand anything.

## 6. Image generation engine and cost cap

**Likeness.**
- **Images.** An OpenAI-compatible image-edit endpoint with a FLUX-family
  model: reference photo in, 1024² image out. Output is deterministic, so
  variety comes from a fixed list of prompt variations.
- **Prompt template.** Framing depends on the use. The face is kept as-is,
  and scene and product text is sanitised (braces and angle brackets
  stripped, single line, 200 characters max).
- **Cost cap.** Two daily budgets in micro-USD, one site-wide and one per
  brand.
  - Each reservation is one atomic guarded upsert, made before any billed
    call. If the brand budget fails, the site reservation is refunded.
  - Nothing is refunded when the call itself fails (conservative).
  - Over either cap means `429`.
- **Extras.** A TEE attestation of the model was recorded but never blocked
  anything. Video ran on a separate provider with its own caps.

**Celo mapping.**
- **Two budgets, two layers.**
  - x402 means the brand pays per render, so the brand's spend cap is now the
    **Altana session key** cap, enforced on-chain.
  - The service still needs its **own** atomic daily cost cap: site-wide,
    per agent and **per human (Self nullifier)**. Unpaid or failed renders
    still cost us provider money.
- **Formats.** They map to output sizes: 9:16, 1:1 and 16:9. The format bit
  is settled on-chain.

**What changes.**
- **Per-human cap.** It is keyed by the Self nullifier, not by IP or account.
- **No video and no TEE** for the hackathon (stretch goal).

## 7. Verify page

**Likeness.**
- **In-app page.** Drop a file (hashed in the browser, never uploaded) or
  paste a sha256. It calls the contract's `verify` view and shows Licensed,
  Expired or Revoked, or Unknown, with creator, brand, use, amount and
  time.
- **Static verifier.** No framework. It hashes the file with WebCrypto and
  makes a direct RPC call, so it works without the app's server.

**Celo mapping.**
- **What it checks.**
  - Hash the file in the browser, then call `receiptByRender(sha256)` on
    FaceprintRegistry through a public Celo RPC.
  - Show the receipt, the licence (current revoked/expired state via
    `renderStatus`), the creator, the payer agent and its Self Agent ID, and
    the settle tx with its attribution check (`verifyTagged`).
  - Ship a static single-file version too.
- **Verdict wording.** Show "licensed at render time" separately from
  "licence now revoked": a revoke does not erase history.

## 8. Dashboard layout

**Likeness.**
- **Navigation.** Dashboard, Creators, Verify, Trust, How it works.
- **Creator home.**
  - A profile header.
  - Five stats: Earned, Ads approved, Waiting for you, Revoked, Brands.
  - A "Waiting for you" panel.
  - A grid of ads made with your face, each with a Revoke action.
  - A licences list, editable terms, and a public-record panel.
- **Brand workspace.**
  - Escrow and limits chips, and five stats.
  - Set-up steps: deposit, limits, agent key with kill switch.
  - The agent brief, the shortlist (top 3 plus not eligible, with reasons),
    and a live agent console.
  - Licences, ads, and an activity log.

**Celo mapping.**
- **Creator dashboard.**
  - Stats: Earned (USDC), Renders, Active licences, Revoked.
  - Licence cards: price, cap used / cap, formats, expiry, do-not list, and
    a big one-tap **Revoke** button.
  - A render feed with receipt links, and a Verify link.
- **Brand / agent view.**
  - The Altana session card: cap left, allowlist, expiry, **Revoke session**
    in one tx.
  - The Self Agent ID card: agentId, linked human, proof freshness.
  - An x402 spend log and a renders grid.
- **Same lessons.** One clear kill switch per side, live agent steps, and
  synthetic personas clearly labelled.

---

## Security lessons carried forward

1. Prefer a scoped, revocable agent capability over a server-held full key.
   Here that is the Altana session key.
2. Hash the final bytes once, and use that one hash for storage, serving and
   the receipt.
3. Every LLM gate fails closed, its output is validated against a schema in
   code, and it never decides identity or payment.
4. Reserve cost-cap budget atomically before every billed call.
5. Re-read chain state immediately before acting.
6. Keep unpaid or unlicensed media private, and never mark it public
   permanently.
7. Never rate-limit on a spoofable `x-forwarded-for`; key limits on the
   verified agent and human.
8. Synthetic test faces only, labelled everywhere.

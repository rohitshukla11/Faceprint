# Research: Celo agent stack for Faceprint

Checked 5 Dec 2026, from live docs, npm tarballs and type definitions. No
package code was executed and no transaction was sent.

**Versions:**
- `@celo/attribution-tags` **0.7.0** (2026-11-26)
- `@selfxyz/agent-sdk` **0.3.1**: BUSL-1.1 licence, depends on ethers v6
- `@x402/extensions` **2.33.0**
- `viem` **2.58.10**

Note: the Celo docs moved to `/build/agents/*`. Old
`/build-on-celo/build-with-ai/*` URLs still show up in search results.

## ⚠ Contradictions with the plan (read first)

1. **For x402 payments, the Altana spend cap and allowlist are only
   enforced by the SDK, not on-chain.** An `exact` x402 payment is an
   EIP-3009 signature checked through ERC-1271, so it never goes through the
   account's guarded `execute`.
   - Altana's own docs say the cap is applied inside the SDK process.
   - Changelog #164: a session capped at 0.005 USDC/day paid 0.02 USDC on
     Sepolia.
   - On-chain, only expiry, revocation and the signature-checker gate are
     enforced.
   - → Use the fallback in §e: pay through `execute` to an allow-listed
     registry `pay()`. This needs a contract change; see the open questions.
2. **x402 settlement txs will not carry our ERC-8021 tag.**
   - The Celo facilitator (`api.x402.celo.org`) does not write tags yet;
     x402-rs PR #99 is still open.
   - Altana's x402 client also drops the `extensions` echo.
   - Only txs we or Altana submit can be tagged.
   - The §e fallback fixes this as well: the payment becomes an Altana
     intent, and that intent is tagged.
3. **Altana does not use ERC-4337 userOps.**
   - It is Porto-based: an EIP-7702-delegated EOA running `IthacaAccount`.
     Signed intents are relayed through `Orchestrator.execute`.
   - The tag sits inside the intent's calls, not at the end of `tx.input`.
   - Verify with `@celo/attribution-tags` ≥ 0.7.0 `verifyTx`/`verifyIntents`.
     `tagged.ts` already uses it.
   - Altana's `execute` adds `altana,<appCode>` itself; see §f.
4. **The Self Agent ID registry is not indexed on 8004scan.** Register in
   the canonical ERC-8004 registry too (your fallback plan). The two
   agentIds differ.
5. **Self per-human limits.**
   - `sybilLimit(0)` disables nullifier lookup. Use `sybilLimit(10)` and
     enforce our own quota keyed on `nullifier`.
   - The built-in rate limit counts per agent and is held in memory.
   - The Self signature does not cover the x402 payment header, so bind
     payer ↔ agent ourselves.
6. **No gas sponsorship on Altana.**
   - Relay fees come out of the wallet. Fee tokens: CELO, USDC, USDT, USAT
     or EURm.
   - The spend cap also covers fees.
   - KeyStore registration costs CELO, about 9.2 CELO in the changelog
     example; `register: false` skips it.
7. **cUSD (now USDm) is not payable through the Celo x402 facilitator.**
   - Mainnet supports USDC, USDT and USAT through eip3009, plus 7 local
     stables through Permit2.
   - **Celo Sepolia supports USDC only.**
8. **Facilitator details.**
   - `/settle` needs an `X-API-Key`, created in the x402.celo.org dashboard.
   - The fee is gas plus 0.3%.
   - The `"$0.01"` price shorthand throws on Celo; pass an explicit
     `{amount, asset, extra:{name,version}}`.
9. **No canonical ERC-8004 ValidationRegistry on Celo.** Only Self deploys
   one.

---

## a. ERC-8004 registries

**Canonical (reference) registries:**

| Chain | IdentityRegistry | ReputationRegistry |
|---|---|---|
| Celo mainnet 42220 | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` | `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63` |
| Celo Sepolia 11142220 | `0x8004A818BFB912233c491871b3d84c89A494BD9e` | `0x8004B663056A597Dffe9eCcC1965A193B7388713` |

Sources: https://docs.celo.org/build/agents/8004.md (Contract deployments) and
https://github.com/erc-8004/erc-8004-contracts (README). No canonical
**ValidationRegistry** is deployed on either chain.

**Self Agent ID runs its own contracts,** covering all three ERC-8004 roles:

| Contract | Mainnet | Sepolia |
|---|---|---|
| SelfAgentRegistry ("Self Agent ID", SAID) | `0xaC3DF9ABf80d0F5c020C06B04Cced27763355944` | `0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379` |
| SelfReputationRegistry | `0x69Da18CF4Ac27121FD99cEB06e38c3DC78F363f4` | `0x3Bb0A898C1C0918763afC22ff624131b8F420CC2` |
| SelfValidationRegistry | `0x71a025e0e338EAbcB45154F8b8CA50b41e7A0577` | `0x84cA20B8A1559F136dA03913dbe6A7F68B6B240B` |
| SelfHumanProofProvider | `0x4b036aFD959B457A208F676cf44Ea3ef73Ea3E3d` | `0x5E61c3051Bf4115F90AacEAE6212bc419f8aBB6c` |

Sources: https://docs.self.xyz/docs/agent-id/smart-contracts/,
https://docs.celo.org/build/agents/self-agent-id.md, and the SDK's `NETWORKS`
constant.

**Is the Self registry indexed on 8004scan? No.**
- https://8004scan.io/networks lists only the `0x8004A169…` and `0x8004BAa1…`
  contracts for Celo.
- https://testnet.8004scan.io/networks lists only `0x8004A818…` and
  `0x8004B663…`.
- The public API (`api.8004scan.io/api/v1/agents?chain_id=42220`) returned
  only canonical-registry agents.
- Celo docs: "These are Self's own deployments … separate contracts; an agent
  can be registered in both." The discovery guide
  (https://docs.celo.org/build/agents/x402-get-discovered.md) points to the
  canonical registry, with `services` and `x402Support: true`.

**Decision: register in both** (keeps your plan).
- The two agentIds will differ and are not linked on-chain.
- Cross-reference them in the agent registration JSON `registrations[]`, as
  `eip155:42220:<registry>:<id>`.
- Canonical `register()` mints to `msg.sender` and sets `agentWallet` to it,
  so choose the owner key deliberately.
- On the Self registry, plain `register()` reverts with `ProofRequired`.
  Minting happens only through the Self Hub V2 callback or
  `registerWithHumanProof`.

## b. Self Agent ID

**Network names.**
- `NetworkName` is `"mainnet" | "testnet"`. There is no `"celo"` or
  `"celo-sepolia"`.
- `mainnet` is 42220 (`https://forno.celo.org`); `testnet` is 11142220
  (`https://forno.celo-sepolia.celo-testnet.org`).
- The SDK defaults to **mainnet**; the CLI defaults to **testnet**.
- Mainnet needs a real passport or ID; testnet accepts mock documents.

**Registration (linked mode: human = brand owner, agent = separate key).**
- `requestRegistration({ mode: "linked", humanAddress, network,
  disclosures: { minimumAge, ofac } })` returns a `RegistrationSession` with
  `deepLink`/`scanUrl`, `waitForCompletion()` (resolves to
  `{agentId, agentAddress}`) and `exportKey()`.
  - `exportKey()` works only within 30 minutes, and only on the REST path,
    where the server generates the key.
- **Prefer the CLI:** it generates the agent key locally.

  ```
  self-agent register init --mode linked --human-address 0x… --network testnet --minimum-age 18 --ofac --out .self/session.json
  self-agent register open
  self-agent register wait
  self-agent register export
  ```

  `.self/` is gitignored.
- **Ownership.** The human's wallet owns the soulbound NFT. The agent proves
  key ownership by signing a registration challenge.
- **Disclosures** must match what the verifier will require.
- **Proof lifetime.** Proofs expire at min(document expiry, registration +
  365 days). Renew with `requestProofRefresh`.
- Sources: https://docs.self.xyz/docs/agent-id/registration-modes/ and
  https://docs.self.xyz/docs/agent-id/cli/.

**Agent side.**
- `new SelfAgent({ privateKey, network })`, then `agent.fetch(url, init)` or
  `agent.signRequest(method, url, body)`.
- The signature covers `keccak256(timestamp + METHOD + pathWithQuery +
  keccak256(body))`, signed with EIP-191.
- Headers:
  - `x-self-agent-signature`
  - `x-self-agent-timestamp` (ms)
  - `x-self-agent-address` (informational only; the identity is recovered
    from the signature)
  - Ed25519 agents also send `x-self-agent-keytype` and `x-self-agent-key`.
- Source: https://docs.self.xyz/docs/agent-id/sdk-integration/.

**Verifier side (the render service).**
- Build it with `SelfAgentVerifier.create().network("mainnet").requireAge(18)
  .sybilLimit(10).includeCredentials().build()`.
    **Not `.requireOFAC()`:** see "Self on mainnet: document types" below.
- Then use it one of two ways:
  - `verifier.verify({ signature, timestamp, method, url, body })`, which
    returns `{ valid, agentAddress, agentId, agentCount, nullifier, error,
    … }`;
  - or `verifier.auth()` as Express middleware, which sets `req.agent` and
    needs `req.rawBody`.
- Defaults:
  - max age 5 minutes;
  - in-memory replay protection;
  - `requireSelfProvider` true;
  - `maxAgentsPerHuman` (the sybil limit) **1**.

**Per-human limits (sybil limit and nullifier).**
- **What it is.** The nullifier is shared by all agents of the same human.
  The registry caps a human at 10 agents on mainnet and has no cap on
  testnet.
- **⚠ SDK gotcha.** With `sybilLimit(0)` the SDK **skips fetching the
  nullifier** (it returns `0n`).
  - This is the opposite of what the docs suggest. Source: `checkOnChain` in
    `dist/SelfAgentVerifier.js`.
  - **Use `sybilLimit(10)`.** That fetches the nullifier without rejecting a
    human who holds several agents. Then key our own per-human quotas and
    cost caps on `nullifier`, in a persistent store.
- **Rate limiting.** The built-in `rateLimit` counts per agent, not per
  human, and keeps its state in memory.
- `requireOFAC()` reads only `ofac[0]`, so EU ID and Aadhaar holders fail it.
- Sources: https://docs.self.xyz/docs/agent-id/erc-8004/ and
  https://docs.self.xyz/docs/agent-id/verification-patterns/.

**The Self signature does not cover the x402 payment header.**
- **Bind the payer yourself.** Require the x402 payer, or the smart wallet
  the agent controls, to be the address registered for this agent.
- **Re-sign the retry.** The 402 → pay → retry request needs a fresh
  signature, because replay protection rejects reused ones.

## Attribution tags (ERC-8021): basis for `tagged.ts`

- **API (0.7.0):**
  - `toDataSuffix(code | codes)` (Schema 0)
  - `toRoleDataSuffix({app, wallet, service})` (Schema 2)
  - `fromDataSuffix(data)`: accepts full calldata and parses from the end
  - `verifyTx({client, hash})`: never throws; an RPC error returns null
  - `verifyUserOps`, `verifyIntents`
  - `fromEntryPointCalldata`, `fromOrchestratorCalldata`
  - `withAttribution(code)`: a viem extension; does **not** wrap `sendCalls`
  - `codeFromRepo`, `codeFromHostname`
  - Source: package `dist/index.d.ts` and the README
    (https://github.com/celo-org/attribution-tags).
- **Code format.** `[a-z0-9_]`, 1–32 bytes. Wire format: the code, then a
  length byte, then schema byte `0x00`, then the 16-byte marker
  `0x8021…8021`.
- **Which code to use.**
  - Programs credit only the **assigned** code.
  - Faceprint uses the **hackathon-issued** code, set only in the local
    `.env` as `ATTRIBUTION_CODE`. It is never hard-coded in the repo.
  - Source: https://github.com/celo-org/attribution-tags/blob/main/BUILDERS.md
- **Smart accounts.**
  - `verifyTx` decodes ERC-4337 `handleOps` (EntryPoint v0.6–v0.9). It
    credits the op's `sender` only if that op's `UserOperationEvent` reports
    success.
  - It also decodes **relayed intents** through the Porto-style
    Orchestrator (`execute(bytes)`). The README names **Altana** as an
    example.
  - Orchestrator addresses: Celo mainnet
    `0xAF140d0416A994Aebb3fA6212B16CE6700f09751`, Celo Sepolia
    `0xcb5CEf3C54aa90e9A7ad602A258D3d360cC862B9`.
  - An intent is credited only if the receipt contains `IntentExecuted` with
    `err == 0`.
- **x402 builder code.**
  - The seller declares its code in the 402 response,
    `extensions["builder-code"].info.a`, using `declareBuilderCodeExtension`
    from `@x402/extensions/builder-code`.
  - A paying client adds `s` with `BuilderCodeClientExtension`. The
    facilitator adds `w`.
  - **Not live on Celo:** `api.x402.celo.org` emits no Schema 2 tags yet.
    https://github.com/x402-rs/x402-rs/pull/99 is still open. Declaring the
    code now is harmless.
  - Source: https://docs.celo.org/build/agents/attribution-tags.md

## c. x402 on Celo

**Packages (v2).**
- `@x402/core`, `@x402/evm`, `@x402/express`, `@x402/next`, `@x402/fetch`,
  `@x402/hono` and `@x402/extensions` are all **2.33.0**. `@x402/axios` is
  2.32.0.
- The legacy `x402` package is 1.2.0. There is no `@celo/x402`.
- Repo: https://github.com/x402-foundation/x402
- Celo's recipe uses `HTTPFacilitatorClient` with `ExactEvmScheme` from
  `@x402/evm/exact/server`
  (https://docs.celo.org/build-on-celo/build-with-ai/x402.md).

**Facilitator.**
- Mainnet: `https://api.x402.celo.org`.
- Celo Sepolia: `https://api.x402.sepolia.celo.org`.
- `x402.celo.org` is the dashboard only; don't point a server at it.
- `/verify` and `/supported` are open. `/settle` needs an `X-API-Key`.

**Tokens (live `GET /supported`, x402Version 2, scheme `exact`).**

| Network | Token | Address | Rail | EIP-712 domain |
|---|---|---|---|---|
| eip155:42220 | USDC (default) | `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` | eip3009 | USDC / 2 |
| eip155:42220 | USDT | `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e` | eip3009 | Tether USD / 1 |
| eip155:42220 | USAT | `0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771` | eip3009 | Tether America USD / 1 |
| eip155:11142220 | USDC | `0x01C5C0122039549AD1493B8220cABEdD739BC44E` | eip3009 | — |

- Mainnet also settles 7 local stables through Permit2: wARS, wBRL, wMXN,
  wCOP, wPEN, wCLP and cNGN.
- An `upto` scheme is listed as well.
- Facilitator extensions listed: `eip2612GasSponsoring` and
  `payment-identifier`. **`builder-code` is not listed.**
- The `exact` scheme spec defines three rails: eip3009, permit2 and
  erc7710. Celo offers no erc7710.

**Builder code.**
- `extensions: { "builder-code": declareBuilderCodeExtension(code) }` on the
  route, from `@x402/extensions/builder-code`.
- Spec: https://github.com/x402-foundation/x402/blob/main/specs/extensions/builder_code.md
- Not honoured on Celo yet (see contradiction 2).

## d. Altana on Celo

**SDK and architecture.**
- `@altananetwork/sdk` **1.2.0** (2026-11-23; built on `porto@0.2.37`) and
  `@altananetwork/x402-server` **0.4.0**.
- Wallets are EIP-7702-delegated EOAs running `IthacaAccount`. Actions are
  signed intents, relayed through `Orchestrator.execute`.
- Docs: https://docs.altana.network

**Wallet and session.**
- Wallet: `createClient({ chains: [CELO] })`, then
  `client.createWallet({ signer })` (https://docs.altana.network/sdk/setup).
- Session: `client.grantSession({ wallet, signer: admin, permissions: {
  calls: [{ to, signature }], spend: [{ token, limit, period }] }, expiry,
  x402Tokens?, feeToken? })` (https://docs.altana.network/sdk/grant-session).
  - Spend periods follow UTC calendar boundaries.
  - **If `calls` is omitted, the session can call anything.**
- On-chain enforcement covers `execute` only.
  - `GuardedExecutor` in the verified `IthacaAccount` implementation
    (`0x4b5d20cd8a3927b500540d9bccddc27385c9fa79`) counts
    max(summed transfer/approve amounts, balance drop) against the cap.
  - It resets approvals made during the batch once the batch ends.
  - Source: https://docs.altana.network/concepts/sessions

**Revoke and gas.**
- Revoke: `client.revokeSession({ wallet, signer: admin, session })`. It is
  one intent on Celo and permanent
  (https://docs.altana.network/sdk/revoke-session).
- Gas: there is **no paymaster**; see contradiction 6.

**Chains.**
- Celo mainnet uses relay `https://relay.altana.network`, KeyStore
  `0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c` and Orchestrator 0.5.5
  `0xaf140d0416a994aebb3fa6212b16ce6700f09751`.
- Celo Sepolia has the full stack: relay
  `https://testnet-relay.altana.network`, KeyStore
  `0xCC3df52B6aD826781AAD86EcEB1459ed0b1Ae3F6` and Orchestrator
  `0xcb5CEf3C54aa90e9A7ad602A258D3d360cC862B9`.
- Sources: https://docs.altana.network/concepts/networks and the relay's
  `wallet_getCapabilities`.

## e. TOP RISK: an x402 payment from an Altana smart wallet

**Can it pay? Mechanically, probably yes. Is the cap enforced? No.**

**Token side.**
- Celo USDC's implementation is `FiatTokenCeloV2_2`. USDT's is
  `TetherTokenCeloExtension`.
- In both, `transferWithAuthorization(…, bytes signature)` uses
  `SignatureChecker`, which falls back to ERC-1271 for contract signers.
- Sources: verified source on celo.blockscout.com, implementations
  `0xda06d4e3…becd` (USDC) and `0xbf83f843…7b98` (USDT).

**Facilitator side.** This is inferred from upstream code, not documented.
- The Celo facilitator is built on x402-rs. x402-rs treats a signature that
  isn't 65 bytes as EIP-1271 and simulates through the token. It also
  supports ERC-6492.
- Going through the token matters. Altana's `isValidSignature` accepts a
  session-key signature only when `msg.sender` is an approved checker, and
  here USDC is the caller.
- The TypeScript reference facilitator (`@x402/evm`) calls
  `isValidSignature` directly and **would reject** the signature.
- Altana's changelog records a Celo mainnet fork test settling USDC, USDT
  and USAT over eip3009.

**Altana client.**
- `fetchWithX402` with `preferRail: "eip3009"`; the default rail is Permit2.
- Needs `x402Tokens: [USDC]` at grant time, or `approveSignatureChecker`.
- Docs: https://docs.altana.network/sdk/x402

**Why the cap fails.**
- Approving USDC as a signature checker lets the session key sign
  EIP-3009 transfers of **any amount to any address**, until expiry.
- The cap and allowlist exist only in the SDK process: an in-memory counter
  that resets when the process restarts.

**Recommended fallback: keep x402 in the HTTP flow and enforce the cap
on-chain.**
1. **Grant the session.**
   - Do **not** approve USDC or Permit2 as signature checkers, so off-chain
     signatures fail on-chain.
   - `calls`: `USDC.approve(FaceprintRegistry, …)` and
     `FaceprintRegistry.pay(…)` only.
   - A USDC `spend` cap and a short `expiry`.
2. **Answer 402.** The render service answers `402` with a
   `PaymentRequired` that offers a **custom scheme**, for example
   `faceprint-onchain`. Its payload is `{ licenceId, jobId, amount, payTo:
   FaceprintRegistry }`, and the `exact` option is left out for agents.
3. **Pay through `execute`.**
   - The agent calls `client.execute([approve, pay])`.
   - `GuardedExecutor` enforces the cap and the allowlist, and clears the
     approval afterwards.
   - The intent carries the ERC-8021 tag.
4. **Retry with proof.** The agent retries the request with
   `PAYMENT-SIGNATURE` = `{ scheme: "faceprint-onchain", txHash, jobId }`
   and a fresh Self Agent ID signature.
5. **Verify, render, settle.**
   - The service verifies the receipt itself: the `Paid` event, amount,
     licence, payer = the agent's wallet, confirmations, and that the tx
     hash hasn't been used.
   - It renders, then `settle(jobId, renderHash)` pays the creator.
   - Spec basis: x402 v2 §7.2. A client-prepaid method "MAY bind a payment
     proof to the request (… marking a transaction as used)". Custom schemes
     implement `SchemeNetworkServer`/`Client` from `@x402/core`
     (https://docs.x402.org/schemes/overview.md). The Celo facilitator
     won't verify a custom scheme, so the service verifies locally.
6. **Keep a standard rail for non-Altana buyers.** Still offer `exact`
   USDC through the Celo facilitator, so x402 interop is demonstrable.
   Also document that with Altana the `exact` rail's cap is advisory only.

**This needs a contract change:**
- `pay()` takes the brand's money first, with consent checked at payment.
- `settle()` then releases it to the creator with the render hash.
- There is a refund path if no render is settled before a timeout, or if
  the licence is revoked in between.

That is a small escrow, which reverses "the registry never holds funds".
See the open questions.

## f. Do Altana transactions keep the ERC-8021 suffix?

**What Altana tags.**
- `execute` appends `altana,<appCode>` to the **last call with data** in
  the intent. Session keys tag too.
- An intent made only of native-coin sends is not tagged.
- Source: https://docs.altana.network/sdk/attribution and
  `dist/attribution.js`.

**Where the tag ends up.** Inside the relay tx it sits mid-calldata, wrapped
and padded. A naive end-of-input parser misses it.

**How to verify.**
- `verifyTx`/`verifyIntents` from `@celo/attribution-tags` 0.7.0 decodes
  `Orchestrator.execute` for the exact Orchestrator Altana uses on Celo.
  - It credits the signer only if the tx succeeded and `IntentExecuted`
    reports `err == 0`.
  - `verifyTagged()` in `packages/chain/src/tagged.ts` wraps it.
- Manual cross-check: `debug_traceTransaction` with `callTracer`, then read
  the input of the inner call from the wallet to the registry.

**Decision (5 Dec 2026).**
- Altana intents get `ATTRIBUTION_CODE` passed as Altana's `appCode`, so the
  tag is `altana,<code>`. We do **not** append our own suffix (no double
  tag).
- Every other tx goes through `tagged.ts`.
- Both kinds are checked with `verifyTx`.
- Altana calls are confined to `packages/chain/src/altana.ts`, and
  `scripts/check-tags.sh` enforces this.

## Self on mainnet: document types (Aadhaar)

Checked 5 Dec 2026 against docs, SDK 0.3.1, Self contract source on GitHub,
and read-only mainnet calls.

**Mainnet registration accepts Aadhaar, but not through the mAadhaar QR.**
- **Contracts.** The Self Hub knows four document types: `E_PASSPORT=1`,
  `EU_ID_CARD=2`, `AADHAAR=3` and `KYC=4` (`AttestationId.sol`). The
  Agent ID registry has no document check of its own.
- **The only gate.** `SelfReputationRegistry` requires a weight per document
  type. On mainnet those are: passport-nfc 100, id-card-nfc 100, aadhaar 80,
  kyc-sumsub 50 (https://docs.self.xyz/docs/agent-id/smart-contracts/).
- **Already used on mainnet.** 18 Aadhaar-backed agents were registered
  between Feb and Dec 2026.
- **The Agent ID docs say "passports and ID cards" only.** The contracts are
  broader.
- **How Aadhaar is entered.** Only the **unmasked e-Aadhaar PDF** works. Get
  it from the UIDAI Aadhaar app or myaadhaar.uidai.gov.in. The QR upload and
  the old mAadhaar app are no longer supported
  (https://docs.self.xyz/docs/self-enterprise/reference/document-specifications/aadhaar/).
  One older page (supported-documents) still mentions the QR.

**No restriction by document type, at registration or in the verifier.**
- **Registration.** The six configs are just age (0/18/21) × OFAC on/off
  (https://docs.self.xyz/docs/agent-id/registration-modes/), and there is
  no document picker.
- **Verifier.** `SelfAgentVerifier` has no document-type option, and
  `VerificationResult` carries no `attestationId`.
- **If we ever need the document type.**
  - Read it from the reputation registry: `getSummary(agentId,
    [registry], "proof-of-human", "aadhaar")`.
  - Cheaper heuristic: `credentials.expiryDate === "UNAVAILABLE"`.
  - Never infer it from `issuingState` or `nationality`.

**Caveats that change our verifier plan.**
- **`.requireOFAC()` always rejects Aadhaar, EU ID and KYC holders.**
  - The SDK checks only `ofac[0]` (passport-number OFAC).
  - For those documents the Hub stores `ofac = [false, nameDob, nameYob]`.
  - Docs list this as a known limitation.
- **Credential checks fail open.** If the credentials RPC read fails, the
  SDK skips the age, OFAC and nationality checks. The skip happens in
  `SelfAgentVerifier.js` (the "skipped if credentials could not be read"
  branch).
- **Age works.** Aadhaar `olderThan = 18` passes `.requireAge(18)`.
- **Nationality.** Aadhaar always writes `nationality = "IND"` publicly.
  Proof expiry is registration + 365 days.
- **Weaker sybil resistance.** Aadhaar nullifiers mix name, DOB and gender.
  So a passport and an Aadhaar for the same person give two different
  nullifiers.

**Decision for Faceprint (both the service agent and brand owners).**
- **Register** with `{ minimumAge: 18, ofac: true }` (config 4). Per Hub
  source, Aadhaar passes it when the name+DOB/YOB OFAC checks are clean.
  - No Aadhaar agent on config 4 was found on mainnet yet. Fallback:
    `{ minimumAge: 18 }` (config 1), which is proven for Aadhaar.
- **Verify** with `requireAge(18)`, `includeCredentials()`, the default
  `requireSelfProvider`, `sybilLimit(10)`, and **no** `requireOFAC()`.
  After `verify()`, our own code:
  - rejects when `credentials` is missing (closes the fail-open gap);
  - requires `olderThan >= 18`;
  - requires `ofac[1] && ofac[2]`. That holds for passports and for
    Aadhaar/EU ID/KYC registered with OFAC on.

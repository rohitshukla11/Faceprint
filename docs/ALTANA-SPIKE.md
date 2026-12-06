# Altana spike (Celo Sepolia, 5 Dec 2026)

Question: can a brand agent pay Faceprint through an Altana session key whose
limits (spend cap, call allowlist, expiry, one-tx revoke) are enforced by the
wallet, not by our code? Path tested: escrow, `USDC.approve` + `FaceprintRegistry.pay`
in one intent, then `settle` by the service. (x402 payments are signed with the
admin key and bypass the session cap, which is why the escrow path exists.)

**Verdict: GO for the escrow path**, with a fee cap and the fee token set explicitly
(see "What we change"). Both session types enforce all four limits.

Script: [`packages/chain/scripts/altana-spike.ts`](../packages/chain/scripts/altana-spike.ts).
Evidence (tx hashes, quotes, on-chain `spendInfos` reads): [`deployments/altana-spike-sepolia.json`](../deployments/altana-spike-sepolia.json).

> Ran before the one-account model ([ACCOUNTS.md](ACCOUNTS.md)), against registry v1
> (`0xe344b053…2320`), with a separate synthetic creator wallet and a separate Altana
> admin key. The session-key behaviour it proves does not depend on who owns the wallet.

## Setup

| | |
|---|---|
| Altana wallet (EIP-7702, address = admin EOA) | `0xe17446C4bF00c53E961B1Cfbd3115f263282eecC` |
| FaceprintRegistry | [`0xe344b053…2320`](https://celo-sepolia.blockscout.com/address/0xe344b053a8935acb887863bb6201b6fc9cbc2320) |
| Session permissions | calls: `USDC.approve(address,uint256)`, `registry.pay(uint256,bytes32,uint256,uint8)`; spend: 50000 USDC atomic (0.05) per day |
| Licence | #1, synthetic creator, 20000 atomic (0.02 USDC) per render |
| SDK | `@altananetwork/sdk` 1.2.0, `appCode` = our Loops code, `agentIdentity: false` |

## Results

Session B = `register: false` (account-only). Session A = `register: true` (also in the KeyStore).

| Test | B (`register:false`) | A (`register:true`) |
|---|---|---|
| Grant | [`0xbda4bd15`](https://celo-sepolia.blockscout.com/tx/0xbda4bd15ce576efb1be162bb8c80a4f069de7ea28713253984c0570e6b5bf4a1) | [`0x71555656`](https://celo-sepolia.blockscout.com/tx/0x71555656931c0c5a6c3dc42bdb6180ddcaec43bcec8474e30d13115e89f8618a) |
| 1. approve + pay 0.02 (within cap) | confirmed [`0x2769718c`](https://celo-sepolia.blockscout.com/tx/0x2769718c6365daea5359cc9cd8fdffd548e2ee0a094dcf82f1bb312e52cb8136) | confirmed [`0xaf340cd2`](https://celo-sepolia.blockscout.com/tx/0xaf340cd2477d077cbdc56cc5746f653be58b140a393de3c17bf0d23d3b491706) |
| on-chain `spendInfos` after 1 | USDC 20000 / 50000 | USDC 20000 / 50000 |
| 2. pay 0.04 (0.02 + 0.04 > 0.05) | blocked, `spend_limit_exceeded` | blocked, `spend_limit_exceeded` |
| 3a. `USDC.transfer` (allowlisted contract, other selector) | blocked, `call_not_permitted` | blocked, `call_not_permitted` |
| 3b. ERC-8004 `register` (contract not allowlisted) | blocked, `call_not_permitted` | blocked, `call_not_permitted` |
| 4. revoke (one admin intent) | [`0x26c1799b`](https://celo-sepolia.blockscout.com/tx/0x26c1799b6a4654815d31054d1ce9420c9bc84c48c8f414cc8b7e1597305baa31) | [`0x5146705e`](https://celo-sepolia.blockscout.com/tx/0x5146705ec1a1045613536feb49a075d84401c247c4e2e96357d31465c5c9f7f3) |
| 4. pay after revoke | blocked, key unknown | blocked, key unknown |
| settle by service (creator paid) | [`0xc94a2f22`](https://celo-sepolia.blockscout.com/tx/0xc94a2f22f32d5a778a9cd6fd92e3eed1fa0dd6d42979b14f1c4740a131290420) | [`0x1a8c576b`](https://celo-sepolia.blockscout.com/tx/0x1a8c576b0e040b8b50977620816c7f3e4bf118fe2d923a853777ed74b6b9742c) |

Expiry between pay and settle is covered by the contract (it behaves like revoke:
`settle` reverts, `refund` opens immediately) and by the Foundry tests.

**`register: false` holds on-chain.** The limits live in the account contract
(GuardedExecutor in the Ithaca account), not in the KeyStore. The account recorded
the same spend for both sessions at the pay block. What `register:false` loses is
visibility to KeyStore readers, not enforcement.

**Scope of "blocked".** Tests 2, 3 and 4 were refused by the relay when it
simulated the intent against the account, so nothing reached a block. The rules
that refused them are the account's own on-chain checks, and the on-chain
`spendInfos` reads show the account keeping the count. We did not try to bypass
the relay by calling the Orchestrator directly.

## Attribution

- Session intents (the pays) carry `altana,celo_ec48d82b2245`: Altana's `appCode`
  path, as intended. `verifyTx` decodes both codes.
- The grant and revoke intents carry **no tag at all**, neither Altana's nor ours.
  They are admin actions and cannot be credited. (Review note 3.)
- Every other tx (deploy, setup, licence, settle, funding) went through `tagged.ts`
  and was checked with `verifyTagged`.

## Costs

All figures are what the wallet actually lost, read at the receipt block.

| Item | Sepolia (CELO) |
|---|---|
| KeyStore registration, per key | 0.2392 (oracle fee + 10% margin) |
| First grant on a fresh wallet, `register:false` (root key is registered first; there is no way to skip it) | 0.505 |
| Grant, `register:true` (session key in KeyStore) | 0.475 |
| Grant, `register:false`, root key already registered | 0.194 |
| One approve + pay intent (relay fee) | 0.1895 |
| Revoke intent | 0.175 to 0.179 |

**Why the relay fee is high.** The relay bills the quoted `combinedGas`, not the
gas used. Pay intent: 2,433,177 quoted vs 313,369 used, so the wallet paid
0.1895 CELO for 0.0157 CELO of gas (about 12x). Revoke: about 36x. (Review note 1.)

**Fees count against a cap.** The SDK adds a daily spend cap on each fee token
that has none (`addFeeSpendCaps`, default one whole token). With CELO fees the
session got a native cap of 1 CELO/day. The account charged each fee against it
(`spendInfos` native line: 0.1895 / 1 after one pay). A fee paid in USDC goes
against the USDC payment cap instead: the relay quoted 0.609 USDC for one
0.02 USDC pay, more than the whole 0.05 cap, and refused the intent.

### Brand-new brand wallet: CELO it needs

The brand pays this from its own wallet. We cannot fund it.

| | `register:false` | `register:true` |
|---|---|---|
| Sepolia, measured (grant + first pay) | 0.505 + 0.19 ≈ **0.70** | ≈ 0.24 more for the session key, about **0.94** |
| Sepolia, relay quote (grant only) | 0.837 | 1.150 |
| Mainnet, registration only (relay quote) | **11.56** | **23.12** |
| Mainnet, relay fee per intent (estimate) | ~0.76 | ~0.76 |
| Mainnet, grant + first pay (estimate) | **~13.1** | **~24.7** |

The mainnet relay fee is an estimate: the base fee today is 200 gwei on mainnet
vs 50 gwei on Sepolia, and the relay prices about 2.43M gas per pay. The relay
will not quote fees for an empty wallet, so the exact figure needs a funded wallet.
**Recommendation: `register:false`.** Same enforcement, half the registration cost.

## What we change

1. Relay fees stay in CELO (`feeToken: NATIVE_TOKEN`), so the USDC cap measures
   payments only.
2. Set the fee cap explicitly: `grantFaceprintSession({ feeSpendLimitWei })`.
   At ~0.76 CELO per mainnet intent the SDK default (1 CELO/day) allows one pay a
   day. Size it to the brand's daily renders.
3. Use a fresh session key for every grant: a revoked key stays registered in
   the KeyStore, and a `register:true` grant with it fails with
   `KeyStore: key already registered`.
4. Read balances and `spendInfos` at the receipt's block, with retries: Forno is
   load-balanced, and a "latest" read right after a tx can come from a node behind.

## Notes for the Altana product review

Post in Altana's Telegram SDK Bug Report channel. Mainnet tx hashes are needed
there, so this goes after the mainnet run.

1. **Relay fee billed on quoted gas, not gas used.** 2.43M quoted vs 313k used
   for approve + pay (12x); 36x for revoke. Bill used gas, or refund the gap.
2. **KeyStore fee on mainnet.** 11.56 CELO per key on mainnet vs 0.239 on Sepolia.
   A brand needs 11.56 CELO before its first pay, even with `register:false`,
   because the root key is always registered (`buildFirstActionPrepend`). Allow
   skipping it, or document it at the top of the session docs.
3. **Grant and revoke intents are untagged.** Only session intents carry
   `altana,<appCode>`. Admin intents should carry the tag too, so a builder's
   setup and revokes count.
4. **Revoke leaves the key in the KeyStore.** Re-granting the same key with
   `register:true` fails with `KeyStore: key already registered`. Either
   unregister on revoke or let a grant reuse the entry.
5. **Implicit fee cap.** `addFeeSpendCaps` silently adds a 1-token/day cap. It
   works, but it surprised us: at mainnet fees it allows one intent a day. Make
   `feeSpendLimit` a visible part of the grant, or log the cap it added.
6. **USDC fees and the payment cap.** With `feeToken` = the capped token, the fee
   is charged against the payment cap (0.609 USDC fee vs a 0.05 cap). That is
   arguably right, but the error was `insufficient_funds` (wallet short) or a bare
   relay refusal (status 300), never `spend_limit_exceeded`.
7. **Quote for an empty fresh wallet understates.** On mainnet the
   `register:false` line has `value`/`needed` 0 (and no `rootRegistration`) while
   its reason says "needs about 11.56 CELO"; the `register:true` line has 11.56
   while its reason says 23.12. On a funded Sepolia wallet the same lines were
   right (0.239 and 0.478). The amounts should include the root-key registration
   the reason mentions.

8. **7702 authorization with `chainId: 0`.** The first action's authorization
   ([`0xb6bc54a5`](https://celo-sepolia.blockscout.com/tx/0xb6bc54a579f6d5aa31a7dcfa1b5660c40531862ca179f582662db946067b4ac7))
   has `chainId 0x0`, so it is valid on any chain where the EOA's nonce matches,
   and `provisionAlso` sets the wallet up on Ethereum for Celo. Fine for a
   dedicated wallet; risky if a user brings a personal EOA. Document it, or sign
   per chain. (This is why Faceprint uses a dedicated Altana wallet per account:
   [ACCOUNTS.md](ACCOUNTS.md).)

## Run history

The first run (same day) used `licenceCount` read straight after
`registerLicence`. A lagging RPC node returned 0, so every pay hit our own
`LicenceNotFound(0)`, and the blocks that run shows for tests 1 and 2 are ours,
not Altana's. The script now takes the licence id from the `LicenceRegistered`
event. That run still showed tests 3a, 3b and 4 blocked, and its grants and
revokes ([`0xb6bc54a5`](https://celo-sepolia.blockscout.com/tx/0xb6bc54a579f6d5aa31a7dcfa1b5660c40531862ca179f582662db946067b4ac7),
[`0x8477e716`](https://celo-sepolia.blockscout.com/tx/0x8477e716c45206bf456634182743dd72ca94b1eecb1703076225c957f573c6bf),
[`0x29a05881`](https://celo-sepolia.blockscout.com/tx/0x29a058816c1e460b39de6ae461a0efd01aeb563ead3782d1feaa21c30fc5fbbe),
[`0xe5c974c1`](https://celo-sepolia.blockscout.com/tx/0xe5c974c152cd376b6791790be550c4e1c3b84d9d612a62ce3a6638952ddc85d8))
give the fresh-wallet costs above. In the second run of A, the intent for test 1
and the revoke confirmed, but the script then threw on a lagging read; their
hashes were recovered from the `JobPaid` log and the wallet's logs, and the job
was settled afterwards. The evidence file marks those entries `recovered`.

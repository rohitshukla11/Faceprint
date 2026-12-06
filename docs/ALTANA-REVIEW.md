# Altana product review (Faceprint)

These notes are for the SDK - Bug Report channel in Altana's Telegram. Each
finding comes from our own runs, and each can be reproduced from this repo.

- **SDK:** `@altananetwork/sdk` 1.2.0.
- **Client setup:** `createClient({ appCode, agentIdentity: false })`, relay fees in CELO (`feeToken: NATIVE_TOKEN`).
- **Use case:** a brand's agent pays FaceprintRegistry from an Altana session key:
  - allowlist: `token.approve(address,uint256)` and `registry.pay(uint256,bytes32,uint256,uint8)`;
  - a daily spend cap on the payment token;
  - an expiry;
  - one-intent revoke.
- **Code:** `packages/chain/src/altana.ts`. Measurements: [ALTANA-SPIKE.md](ALTANA-SPIKE.md).

**Mainnet:** not run yet. The run is waiting for the brand wallet to be funded:
the account registration alone is 11.375 CELO (relay quote, 6 Dec 2026). The
mainnet hashes go here once it runs. Every hash below is from Celo Sepolia.

| What | Celo Sepolia | Celo mainnet |
|---|---|---|
| Altana wallet (EIP-7702, address = admin EOA) | `0xe17446C4bF00c53E961B1Cfbd3115f263282eecC` | `0x805e788b7fc7eE7A9Fccf294c73A095b229FceeB` (not funded yet) |
| Grant, `register:false` | [0xbda4bd15…](https://celo-sepolia.blockscout.com/tx/0xbda4bd15ce576efb1be162bb8c80a4f069de7ea28713253984c0570e6b5bf4a1) | pending |
| approve + pay within the cap | [0x2769718c…](https://celo-sepolia.blockscout.com/tx/0x2769718c6365daea5359cc9cd8fdffd548e2ee0a094dcf82f1bb312e52cb8136) | pending |
| pay over the cap | blocked, `spend_limit_exceeded` | pending |
| Revoke | [0x26c1799b…](https://celo-sepolia.blockscout.com/tx/0x26c1799b6a4654815d31054d1ce9420c9bc84c48c8f414cc8b7e1597305baa31) | pending |
| pay after revoke | blocked, key unknown | pending |

## Findings

1. **The relay bills quoted gas, not gas used.**
   - approve + pay was quoted at 2,433,177 gas and used 313,369, so the wallet paid 0.1895 CELO for 0.0157 CELO of gas (about 12x).
   - Revoke: about 36x.
   - On mainnet, at a 200 gwei base fee, that is about 0.76 CELO per pay intent.
   - Ask: bill the gas used, or refund the gap.
2. **The KeyStore registration fee on mainnet is large, even with `register:false`.**
   - The root key is always registered first (`buildFirstActionPrepend`).
   - Fee per key: 0.239 CELO on Sepolia, 11.375 CELO on mainnet (relay quote, 6 Dec 2026).
   - A brand therefore needs over 11 CELO before its first pay.
   - Ask: let the first action skip it, or state it at the top of the session docs.
3. **Grant and revoke intents carry no tag.**
   - Only session intents carry `altana,<appCode>`.
   - Admin intents (grant, revoke) carry neither Altana's tag nor ours, so a builder's setup and revokes are not credited.
4. **Revoke leaves the key in the KeyStore.** Granting the same key again with `register:true` fails with `KeyStore: key already registered`. Either unregister on revoke, or let a grant reuse the entry.
5. **The fee cap is implicit.**
   - `addFeeSpendCaps` silently adds a daily cap of one whole fee token.
   - At mainnet fees, that allows about one pay a day.
   - Ask: make `feeSpendLimit` a visible part of the grant, or log the cap it added.
6. **A fee in the capped token gets misleading errors.**
   - With `feeToken` set to the capped payment token, the fee is charged against the payment cap: a 0.609 USDC fee against a 0.05 cap.
   - The error was `insufficient_funds`, or a bare relay refusal (status 300), never `spend_limit_exceeded`.
7. **No fee quote for an empty wallet.**
   - `quoteGrantSession` on an unfunded wallet returns only the registration line ("needs about 11.375119 CELO").
   - It returns no relay fee, so a builder cannot work out the total CELO a brand needs before funding it.

## Reproduce

```bash
FACEPRINT_CHAIN=celo pnpm --filter @faceprint/chain altana:quote            # registration quote, nothing sent
FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain altana:spike     # grant, pay, over cap, off allowlist, revoke (Sepolia)
```

# Altana product review (Faceprint)

These notes are for the SDK - Bug Report channel in Altana's Telegram. Each
finding comes from our own runs, and each can be reproduced from this repo.

**Posted:** https://t.me/c/4417581467/15/237 (SDK - Bug Report channel; logged by Altana as #205), with the mainnet grant and pay hashes and the Altana wallet `0x805e788b7fc7eE7A9Fccf294c73A095b229FceeB`.

- **SDK:** `@altananetwork/sdk` 1.2.0.
- **Client setup:** `createClient({ appCode, agentIdentity: false })`, relay fees in CELO (`feeToken: NATIVE_TOKEN`).
- **Use case:** a brand's agent pays FaceprintRegistry from an Altana session key:
  - allowlist: `token.approve(address,uint256)` and `registry.pay(uint256,bytes32,uint256,uint8)`;
  - a daily spend cap on the payment token;
  - an expiry;
  - one-intent revoke.
- **Code:** `packages/chain/src/altana.ts`. Measurements: [ALTANA-SPIKE.md](ALTANA-SPIKE.md).

**Mainnet:** run on 6 Dec 2026, from the account holder's own Altana wallet.
Their brand agent bought a render of their own licensed face, so the
receipt is **self-paid**. Full record: [MAINNET-EVIDENCE.md](MAINNET-EVIDENCE.md).

| What | Celo Sepolia | Celo mainnet |
|---|---|---|
| Altana wallet (EIP-7702, address = admin EOA) | `0xe17446C4bF00c53E961B1Cfbd3115f263282eecC` | [`0x805e788b7fc7eE7A9Fccf294c73A095b229FceeB`](https://celo.blockscout.com/address/0x805e788b7fc7eE7A9Fccf294c73A095b229FceeB) |
| Grant, `register:false` (cap 0.05/day, fee cap 2 CELO/day, 24 h) | [0xbda4bd15…](https://celo-sepolia.blockscout.com/tx/0xbda4bd15ce576efb1be162bb8c80a4f069de7ea28713253984c0570e6b5bf4a1) | [0xd945f4b0…](https://celo.blockscout.com/tx/0xd945f4b03ae4e03adb03c37ae9f68effc627e08a47d73f0f032d935b7f2240c9) |
| approve + pay within the cap (0.02) | [0x2769718c…](https://celo-sepolia.blockscout.com/tx/0x2769718c6365daea5359cc9cd8fdffd548e2ee0a094dcf82f1bb312e52cb8136) | [0xd5ef76e8…](https://celo.blockscout.com/tx/0xd5ef76e87ca8a81f304c943652b9ef6905ce710ed28092adb0d540974391b29a), then settle [0x42cdf9df…](https://celo.blockscout.com/tx/0x42cdf9df5eb1eb492ddc93ac6104fa4158b9f7af03c6b148b597383add9f6908) (self-paid) |
| pay over the cap | blocked, `spend_limit_exceeded` | 0.06 after 0.02: blocked, `spend_limit_exceeded` |
| Revoke | [0x26c1799b…](https://celo-sepolia.blockscout.com/tx/0x26c1799b6a4654815d31054d1ce9420c9bc84c48c8f414cc8b7e1597305baa31) | [0x6fc49e46…](https://celo.blockscout.com/tx/0x6fc49e46e457ce6ff39a11cb6be926dac2f30e2478f903783cd352c3e15c3f89) |
| pay after revoke | blocked, key unknown | blocked, "Key hash … is unknown" |

## Findings

1. **The relay charges a multiple of the gas used.**
   - Sepolia: approve + pay was quoted at 2,433,177 gas and used 313,369, so the wallet paid 0.1895 CELO for 0.0157 CELO of gas (about 12x). Revoke: about 36x.
   - Mainnet (200 gwei): the pay used 315,975 gas (0.0632 CELO) and was charged 0.1247 CELO (2.0x). The revoke used 131,047 gas (0.0262 CELO) and was charged 0.0757 CELO (2.9x).
   - The quotes were about 2.2x the charge (pay 0.270, revoke 0.164), so a builder over-funds the wallet.
   - Ask: bill the gas used, or show the expected charge next to the quote.
2. **The KeyStore registration fee on mainnet is large, even with `register:false`.**
   - The root key is always registered first (`buildFirstActionPrepend`).
   - Fee per key: 0.239 CELO on Sepolia, 11.375 CELO on mainnet (relay quote, 6 Dec 2026).
   - On mainnet, the first grant was quoted at 12.38 CELO (registration plus a 1.02 relay fee). The wallet was charged 10.815 CELO ([0xd945f4b0…](https://celo.blockscout.com/tx/0xd945f4b03ae4e03adb03c37ae9f68effc627e08a47d73f0f032d935b7f2240c9)), against 0.17 CELO of gas.
   - A brand therefore needs over 11 CELO before its first pay.
   - Ask: let the first action skip it, or state it at the top of the session docs.
3. **Grant and revoke intents carry no tag.**
   - Only session intents carry `altana,<appCode>`. Confirmed on mainnet: the pay [0xd5ef76e8…](https://celo.blockscout.com/tx/0xd5ef76e87ca8a81f304c943652b9ef6905ce710ed28092adb0d540974391b29a) carries `altana,celo_ec48d82b2245`; the grant [0xd945f4b0…](https://celo.blockscout.com/tx/0xd945f4b03ae4e03adb03c37ae9f68effc627e08a47d73f0f032d935b7f2240c9) and the revoke [0x6fc49e46…](https://celo.blockscout.com/tx/0x6fc49e46e457ce6ff39a11cb6be926dac2f30e2478f903783cd352c3e15c3f89) carry none.
   - Admin intents (grant, revoke) carry neither Altana's tag nor ours, so a builder's setup and revokes are not credited.
4. **Revoke leaves the key in the KeyStore.** Granting the same key again with `register:true` fails with `KeyStore: key already registered`. Either unregister on revoke, or let a grant reuse the entry.
5. **The fee cap is implicit.**
   - `addFeeSpendCaps` silently adds a daily cap of one whole fee token.
   - On mainnet a pay was charged 0.125 CELO but quoted at 0.27, so the default 1 CELO/day cap covers three to eight pays, depending on which figure applies. A builder cannot tell from the grant. We set 2 CELO/day explicitly.
   - Ask: make `feeSpendLimit` a visible part of the grant, or log the cap it added.
6. **A fee in the capped token gets misleading errors.**
   - With `feeToken` set to the capped payment token, the fee is charged against the payment cap: a 0.609 USDC fee against a 0.05 cap.
   - The error was `insufficient_funds`, or a bare relay refusal (status 300), never `spend_limit_exceeded`.
7. **No fee quote for an empty wallet.**
   - `quoteGrantSession` on an unfunded wallet returns only the registration line ("needs about 11.375119 CELO").
   - It returns no relay fee, so a builder cannot work out the total CELO a brand needs before funding it.
8. **A short balance hides the cap.**
   - With 0.02 USDT left of a 0.05/day cap, a 0.06 pay failed the quote with `ERC20: transfer amount exceeds balance`, not `spend_limit_exceeded`.
   - The cap refusal appeared only after the wallet held 0.06 USDT.
   - An agent that sees the balance error may ask its owner for funds when the real limit is the session.
   - Ask: check the session's spend limit before simulating the calls.

## Reproduce

```bash
FACEPRINT_CHAIN=celo pnpm --filter @faceprint/chain altana:quote            # registration quote, nothing sent
FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain altana:spike     # grant, pay, over cap, off allowlist, revoke (Sepolia)
```

# Accounts

Faceprint has **one user account type**, as in Likeness. A user's wallet can do
both of these, and the same login shows both:

- **Creator**: register licences on their own face (price, cap, formats,
  do-not list, expiry) and revoke them.
- **Brand**: own a brand agent (its ERC-8004 identity) and a separate Altana
  wallet the agent spends from, and grant the agent its keys.

There are no separate creator or brand account types, and Faceprint never makes
extra wallets for a user.

## Who holds which key

| Kind | Keys | Held by |
|---|---|---|
| User account | the user's own wallet | the user, on their own machine |
| The account's Altana wallet | its admin key (wallet address = that EOA, EIP-7702) | the user, next to their account key |
| Brand agent's own keys | Self Agent ID key (linked to the account's human); Altana session key (cap, allowlist, expiry, revocable) | the agent; granted by the user's account |
| Platform | deployer / registry owner; `faceprint-service` (render service + ERC-8004 owner); `anon-bot` (unverified demo agent) | Faceprint |

The agent never holds the account's key.

## Paying for your own face

Allowed, and labelled. The label is **derived off-chain** from the ERC-8004 link
(decision: option 2, no contract change): a render is **self-paid** when the
licence's creator is the account behind the paying agent, i.e. the owner of the
agent's ERC-8004 identity whose `agentWallet` paid, or the payer itself. This is
what catches the normal case, where the brand tab pays from the account's
separate Altana wallet: the payer address is the Altana wallet, not the creator,
so a payer == creator check alone would miss it.

The registry v2 `selfPaid` flag (job, receipt, `JobPaid`, `RenderSettled`) stays
as it is, but it only covers the narrow case of paying straight from the
creator's own address; receipts and dashboards use the derived label. A
self-paid render counts against the licence cap like any other, and the money
ends up back with the same account. Self-paid renders are never hidden or merged
with brand-paid ones.

## Where this shows up

| Part | What it does |
|---|---|
| Contract | No self-dealing block; unchanged `selfPaid` flag for payer == creator only (Foundry tests `test_selfPaid_*`). Registry v2 on Sepolia: [`0x912fdf9f…730a`](https://celo-sepolia.blockscout.com/address/0x912fdf9f84f4c7790f99bf124b5f18dc132e730a). |
| Service | Does not refuse a creator paying for their own face; `payerLabel()` (`service/src/label.ts`) derives "self-paid" or "paid by brand" from the ERC-8004 owner and puts it on every receipt. |
| Agent CLI | Runs on the account's machine; the agent gets only its own keys. |
| Scripts | `USER_PRIVATE_KEY` is the account (`licence` for the creator role, the brand agent owned by it). It is never generated. |
| Dashboard (later) | One login; Creator and Brand tabs; self-paid renders labelled with the same derived rule. |

## Sepolia demo

One wallet, `0x68343Aa0…10f2`, is the account: it holds licence #1 on registry
v2 and owns `brand-agent` (ERC-8004 #1231, moved there from a retired key), whose
`agentWallet` is the account's Altana wallet `0xe17446C4…eecC`
([`0x5892488f`](https://celo-sepolia.blockscout.com/tx/0x5892488fe460abc2a0430c7012155c88ffc890924f7ef55eca14cac838ffdd3c),
signed by that wallet). It is also the Self human for both Self registrations. On Sepolia the same key happens
to be the platform deployer too; on mainnet the deployer is a separate key.

Retired (extra user wallets from before this model, swept to the account):
`0x6D9e963A…7fC3` (old `brand-agent` owner) and `0x1A840eC6…729b` (synthetic
creator). The Altana spike ran before this change; see [ALTANA-SPIKE.md](ALTANA-SPIKE.md).

## Mainnet real job

Two independent people, each with their own account of this same type: a running club's
owner acting as brand, and a creator acting as creator. Each signs with their
own wallet on their own machine; Faceprint's mainnet key file holds platform
keys only.

## Decision: the Altana wallet is separate, owned by the account

An Altana wallet's address is the EOA of its admin key (EIP-7702). We use a
dedicated Altana wallet, not the account's own EOA. The account owns the brand
agent, and the agent's ERC-8004 `agentWallet` is set to the Altana wallet with
that wallet's own signature (`agents:register -- --set-wallet`): an on-chain
link from account to agent to wallet. The admin key stays with the user.

Why not the account's own EOA: Altana signs the 7702 authorization with `chainId: 0`
(seen on-chain in [`0xb6bc54a5`](https://celo-sepolia.blockscout.com/tx/0xb6bc54a579f6d5aa31a7dcfa1b5660c40531862ca179f582662db946067b4ac7)),
so the signed delegation is valid on any chain where that EOA's nonce matches,
and the SDK also sets the wallet up on Ethereum for Celo (`provisionAlso`). For
a personal wallet that holds other assets, that is a real exposure. (Also a note
for the Altana review.)

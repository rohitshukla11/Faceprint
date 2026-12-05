/**
 * The account's Altana wallet in the browser. Its admin key is generated here and
 * kept in this browser's storage only (never sent to the service). It grants the
 * managed agent a session for the agent's public session key, and revokes it.
 * Relay fees are paid in CELO from the Altana wallet itself.
 */
import { createPublicClient, erc20Abi, http, parseEther, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  altanaClient, createAltanaWallet, faceprintSessionPermissions, grantFaceprintSessionTo, quoteFaceprintGrantTo,
  quoteRevokeAltanaSessionKey, revokeAltanaSessionKey, sessionToStored,
} from "@faceprint/chain/altana";
import { agentWalletDomain, agentWalletTypes } from "@faceprint/chain/erc8004";
import { CHAIN, CHAIN_NAME, NET, REGISTRY, TX_ENV } from "./config";

const KEY = (owner: string) => `faceprint:altana-admin:${CHAIN.id}:${owner.toLowerCase()}`;
export const pub = createPublicClient({ chain: CHAIN, transport: http() });

export const storedAdminKey = (owner: string) => (typeof window !== "undefined" ? (localStorage.getItem(KEY(owner)) as Hex | null) : null);
export function newAdminKey(owner: string) {
  const k = generatePrivateKey();
  localStorage.setItem(KEY(owner), k);
  return k;
}
export function importAdminKey(owner: string, k: string) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error("not a 32-byte hex key");
  localStorage.setItem(KEY(owner), k);
}
export const forgetAdminKey = (owner: string) => localStorage.removeItem(KEY(owner));
export const walletAddressOf = (k: Hex) => privateKeyToAccount(k).address;

const client = () => altanaClient(CHAIN_NAME, TX_ENV);

export async function balances(a: Address) {
  const [celo, token] = await Promise.all([
    pub.getBalance({ address: a }),
    pub.readContract({ address: NET.token.address, abi: erc20Abi, functionName: "balanceOf", args: [a] }),
  ]);
  return { celo, token };
}

/** Registers the wallet with the relay (counterfactual: no transaction). */
export const openWallet = (adminKey: Hex) => createAltanaWallet(client(), adminKey);

export type GrantInput = { adminKey: Hex; sessionAddress: Address; sessionPublicKey: Hex; capAtomic: bigint; hours: number; feeCapCelo?: string };
const grantArgs = async (g: GrantInput) => ({
  wallet: await openWallet(g.adminKey),
  adminKey: g.adminKey,
  sessionAddress: g.sessionAddress,
  sessionPublicKey: g.sessionPublicKey,
  // the allowlist is fixed: USDC.approve + FaceprintRegistry.pay, capped per day
  permissions: faceprintSessionPermissions({ registry: REGISTRY, token: NET.token.address, capAtomic: g.capAtomic, period: "day" }),
  expiry: Math.floor(Date.now() / 1000) + g.hours * 3600,
  register: false,
  feeSpendLimitWei: parseEther(g.feeCapCelo ?? "1"),
});

export async function quoteGrant(g: GrantInput) {
  const q = await quoteFaceprintGrantTo(client(), await grantArgs(g));
  return q.lines.reduce((s, l) => s + (l.needed ?? 0n), 0n);
}
export async function grant(g: GrantInput) {
  const args = await grantArgs(g);
  const s = await grantFaceprintSessionTo(client(), args, TX_ENV);
  if (s.status !== "granted") throw new Error(`grant ${s.status}`);
  return { stored: sessionToStored(s), grantTx: s.transactionHash as Hex | undefined, permissions: args.permissions, expiry: args.expiry };
}

export async function quoteRevoke(adminKey: Hex, sessionPublicKey: Hex) {
  const q = await quoteRevokeAltanaSessionKey(client(), { wallet: await openWallet(adminKey), adminKey, sessionPublicKey });
  return q.lines.reduce((s, l) => s + (l.needed ?? 0n), 0n);
}
export async function revoke(adminKey: Hex, sessionPublicKey: Hex) {
  const r = await revokeAltanaSessionKey(client(), { wallet: await openWallet(adminKey), adminKey, sessionPublicKey }, TX_ENV);
  return r.transactionHash as Hex | undefined;
}

/** EIP-712 consent of the Altana wallet to become the agent's ERC-8004 agentWallet. */
export async function signAgentWallet(adminKey: Hex, agentId: bigint, owner: Address, deadline: bigint) {
  const acct = privateKeyToAccount(adminKey);
  return acct.signTypedData({
    domain: agentWalletDomain(NET.chainId, NET.erc8004.identity), types: agentWalletTypes, primaryType: "AgentWalletSet",
    message: { agentId, newWallet: acct.address, owner, deadline },
  });
}

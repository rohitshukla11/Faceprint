/**
 * The ONLY module allowed to use the Altana SDK (scripts/check-tags.sh).
 *
 * Altana intents are tagged by Altana itself: ATTRIBUTION_CODE is passed as
 * the client's `appCode`, so each intent carries `altana,<code>`. We do NOT
 * append our own suffix here (no double tag). Verify with verifyTagged().
 */
import {
  CELO,
  CELO_SEPOLIA,
  NATIVE_TOKEN,
  createClient,
  signerFromPrivateKey,
  type Client,
  type GrantSessionResult,
  type Session,
  type SessionPermissions,
  type SpendPermission,
} from "@altananetwork/sdk";
import type { Address, Hex } from "viem";
import type { ChainName } from "./chains.js";
import { assertNetworkAllowed, getAttributionCode } from "./tagged.js";

type Env = Record<string, string | undefined>;

export const APPROVE_SIGNATURE = "approve(address,uint256)";
export const PAY_SIGNATURE = "pay(uint256,bytes32,uint256,uint8)";

/**
 * A brand agent's session: it may only approve the payment token and call
 * FaceprintRegistry.pay, within a spend cap. No x402Tokens and no signature
 * checkers are granted, so the session key has no off-chain signing rights
 * (EIP-3009/Permit2 signatures from it fail on-chain).
 */
export function faceprintSessionPermissions(p: {
  registry: Address;
  token: Address;
  capAtomic: bigint;
  period: SpendPermission["period"];
}): SessionPermissions {
  if (p.capAtomic <= 0n) throw new Error("spend cap must be positive");
  return {
    calls: [
      { to: p.token, signature: APPROVE_SIGNATURE },
      { to: p.registry, signature: PAY_SIGNATURE },
    ],
    spend: [{ token: p.token, limit: p.capAtomic, period: p.period }],
  };
}

export function altanaClient(name: ChainName, env: Env = process.env): Client {
  return createClient({
    chains: [name === "celo" ? CELO : CELO_SEPOLIA],
    appCode: getAttributionCode(env), // throws if unset: no untagged intents
    agentIdentity: false, // identities are registered explicitly via tagged.ts
  });
}

const chainIdOf = (client: Client) => client.defaultChainId;

export async function createAltanaWallet(client: Client, adminKey: Hex) {
  return client.createWallet({ signer: signerFromPrivateKey(adminKey) });
}

export async function grantFaceprintSession(
  client: Client,
  args: {
    wallet: Awaited<ReturnType<typeof createAltanaWallet>>;
    adminKey: Hex;
    sessionKey: Hex;
    permissions: SessionPermissions;
    expiry: number;
    /** false: account-only session, no KeyStore registration fee (not visible to KeyStore readers). */
    register?: boolean;
    /**
     * Daily cap, in wei, on the CELO the session may spend on relay fees. The SDK adds this
     * native cap itself (default 1 CELO/day) and charges every CELO relay fee against it;
     * at ~0.19 CELO per intent on Sepolia the default allows ~5 pays a day.
     */
    feeSpendLimitWei?: bigint;
  },
  env: Env = process.env,
): Promise<GrantSessionResult> {
  assertNetworkAllowed(chainIdOf(client), env);
  return client.grantSession({
    wallet: args.wallet,
    signer: signerFromPrivateKey(args.adminKey),
    sessionSigner: signerFromPrivateKey(args.sessionKey),
    permissions: args.permissions,
    expiry: args.expiry,
    register: args.register ?? true,
    // Relay fees in CELO. A fee paid in USDC would be charged against the USDC payment cap.
    feeToken: NATIVE_TOKEN,
    ...(args.feeSpendLimitWei !== undefined ? { feeSpendLimit: args.feeSpendLimitWei } : {}),
  });
}

export async function executeAsSession(
  client: Client,
  session: Session,
  calls: readonly { to: Address; data: Hex; value?: bigint }[],
  env: Env = process.env,
  feeToken: Address = NATIVE_TOKEN,
) {
  assertNetworkAllowed(chainIdOf(client), env);
  return client.execute({ session, calls: calls.map((c) => ({ value: 0n, ...c })), feeToken });
}

/** What the relay would charge for these calls; nothing is signed or sent. */
export async function quoteAsSession(
  client: Client,
  session: Session,
  calls: readonly { to: Address; data: Hex; value?: bigint }[],
  feeToken: Address = NATIVE_TOKEN,
) {
  return client.quoteExecute({ session, calls: calls.map((c) => ({ value: 0n, ...c })), feeToken });
}

/** The non-secret parts of a session, to store after a grant (the key stays in the agent's env). */
export type StoredSession = { walletAddress: Address; publicKey: Hex; expiry: number; permissions: unknown };

export function sessionToStored(session: Session): StoredSession {
  return JSON.parse(JSON.stringify(
    { walletAddress: session.walletAddress, publicKey: session.publicKey, expiry: session.expiry, permissions: session.permissions },
    (_k, v) => (typeof v === "bigint" ? { $bigint: v.toString() } : v),
  ));
}

/** Rebuild a granted session from its stored parts and the agent's own session key. */
export function sessionFromStored(stored: StoredSession, sessionKey: Hex): Session {
  const permissions = JSON.parse(JSON.stringify(stored.permissions), (_k, v) =>
    v && typeof v === "object" && "$bigint" in v ? BigInt(v.$bigint) : v,
  ) as SessionPermissions;
  return { walletAddress: stored.walletAddress, publicKey: stored.publicKey, expiry: stored.expiry, permissions, signer: signerFromPrivateKey(sessionKey) };
}

export async function revokeAltanaSession(
  client: Client,
  args: { wallet: Awaited<ReturnType<typeof createAltanaWallet>>; adminKey: Hex; session: Session },
  env: Env = process.env,
) {
  assertNetworkAllowed(chainIdOf(client), env);
  return client.revokeSession({
    wallet: args.wallet,
    signer: signerFromPrivateKey(args.adminKey),
    session: args.session,
    feeToken: NATIVE_TOKEN,
  });
}

export {
  NATIVE_TOKEN,
  signerFromPrivateKey,
  altanaErrorOf,
  approvedSignatureCheckers,
  CELO_SEPOLIA as ALTANA_CELO_SEPOLIA,
  CELO as ALTANA_CELO,
} from "@altananetwork/sdk";
export type { Client as AltanaClient, Session as AltanaSession };

/** What the grant would cost (relay fee + KeyStore registration value), per leg; nothing sent. */
export async function quoteFaceprintGrant(
  client: Client,
  args: {
    wallet: Awaited<ReturnType<typeof createAltanaWallet>>;
    adminKey: Hex;
    sessionKey: Hex;
    permissions: SessionPermissions;
    expiry: number;
    register?: boolean;
  },
) {
  return client.quoteGrantSession({
    wallet: args.wallet,
    signer: signerFromPrivateKey(args.adminKey),
    sessionSigner: signerFromPrivateKey(args.sessionKey),
    permissions: args.permissions,
    expiry: args.expiry,
    register: args.register ?? true,
    feeToken: NATIVE_TOKEN,
  });
}

/** GuardedExecutor.spendInfos: what the account itself recorded for a session key. */
export const spendInfosAbi = [
  {
    type: "function",
    name: "spendInfos",
    stateMutability: "view",
    inputs: [{ name: "keyHash", type: "bytes32" }],
    outputs: [
      {
        name: "results",
        type: "tuple[]",
        components: [
          { name: "token", type: "address" },
          { name: "period", type: "uint8" },
          { name: "limit", type: "uint256" },
          { name: "spent", type: "uint256" },
          { name: "lastUpdated", type: "uint256" },
          { name: "currentSpent", type: "uint256" },
          { name: "current", type: "uint256" },
        ],
      },
    ],
  },
] as const;

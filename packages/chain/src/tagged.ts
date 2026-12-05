/**
 * The ONLY module allowed to send a transaction, a batch of calls, a user
 * operation or a deployment. Every payload gets the ERC-8021 attribution
 * suffix for ATTRIBUTION_CODE; with the code unset nothing is sent.
 *
 * scripts/check-tags.sh fails the build if send* / writeContract /
 * deployContract appear in any other source file.
 */
import {
  toDataSuffix,
  fromDataSuffix,
  verifyTx,
  type DecodedSuffix,
  type TxClient,
} from "@celo/attribution-tags";
import { concat, encodeDeployData, encodeFunctionData, type Abi, type Address, type Hash, type Hex } from "viem";
import { CELO_MAINNET_ID } from "./chains.js";

type Env = Record<string, string | undefined>;

export class AttributionError extends Error {
  override name = "AttributionError";
}

export interface TagOptions {
  /** Override the code (tests). Defaults to env.ATTRIBUTION_CODE. */
  code?: string;
  env?: Env;
}

/** Reads and validates ATTRIBUTION_CODE. Throws if unset or malformed. */
export function getAttributionCode(env: Env = process.env): string {
  const code = env.ATTRIBUTION_CODE?.trim();
  if (!code) throw new AttributionError("ATTRIBUTION_CODE is unset: refusing to build an untagged transaction");
  try {
    toDataSuffix(code);
  } catch (err) {
    throw new AttributionError(`ATTRIBUTION_CODE is not a valid ERC-8021 code: ${(err as Error).message}`);
  }
  return code;
}

function resolveCode(opts: TagOptions = {}): string {
  return opts.code !== undefined ? getAttributionCode({ ATTRIBUTION_CODE: opts.code }) : getAttributionCode(opts.env);
}

/** Appends the attribution suffix to calldata (idempotent for our own code). */
export function tagData(data: Hex | undefined, opts: TagOptions = {}): Hex {
  const code = resolveCode(opts);
  const base: Hex = data ?? "0x";
  if (base.length > 2 && fromDataSuffix(base)?.codes.includes(code)) return base;
  return concat([base, toDataSuffix(code)]);
}

/** Mainnet sends need FACEPRINT_MAINNET=confirm in the environment. */
export function assertNetworkAllowed(chainId: number | undefined, env: Env = process.env): void {
  if (chainId === CELO_MAINNET_ID && env.FACEPRINT_MAINNET !== "confirm") {
    throw new Error("Celo mainnet send blocked: set FACEPRINT_MAINNET=confirm after a dry run and explicit approval");
  }
}

// Structural client shapes, so viem wallet clients, smart-account clients and
// test doubles all fit without importing their heavy generic types.
export interface TxSender {
  chain?: { id: number } | null;
  sendTransaction(args: Record<string, unknown>): Promise<Hash>;
}
export interface CallsSender {
  chain?: { id: number } | null;
  sendCalls(args: Record<string, unknown>): Promise<unknown>;
}
export interface UserOpSender {
  chain?: { id: number } | null;
  sendUserOperation(args: Record<string, unknown>): Promise<Hash>;
}

export interface Call {
  to: Address;
  data?: Hex;
  value?: bigint;
}

export interface TxRequest {
  /** Omit for a contract creation. */
  to?: Address;
  data?: Hex;
  value?: bigint;
  [extra: string]: unknown;
}

/** Send a raw transaction with the attribution suffix appended. */
export async function sendTagged(wallet: TxSender, req: TxRequest, opts: TagOptions = {}): Promise<Hash> {
  const data = tagData(req.data, opts);
  assertNetworkAllowed(wallet.chain?.id, opts.env);
  return wallet.sendTransaction({ ...req, data });
}

export interface WriteRequest {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
  [extra: string]: unknown;
}

/** Contract write = encode calldata + sendTagged. Simulate first with a public client. */
export async function writeTagged(wallet: TxSender, req: WriteRequest, opts: TagOptions = {}): Promise<Hash> {
  const { address, abi, functionName, args, ...rest } = req;
  const data = encodeFunctionData({ abi, functionName, args } as Parameters<typeof encodeFunctionData>[0]);
  return sendTagged(wallet, { ...rest, to: address, data }, opts);
}

export interface DeployRequest {
  abi: Abi;
  bytecode: Hex;
  args?: readonly unknown[];
  [extra: string]: unknown;
}

/** Contract creation with the suffix after the constructor args (ignored by abi.decode). */
export async function deployTagged(wallet: TxSender, req: DeployRequest, opts: TagOptions = {}): Promise<Hash> {
  const { abi, bytecode, args, ...rest } = req;
  const data = encodeDeployData({ abi, bytecode, args } as Parameters<typeof encodeDeployData>[0]);
  return sendTagged(wallet, { ...rest, data }, opts);
}

/** Tags every call in a batch / intent / user operation. */
export function tagCalls(calls: readonly Call[], opts: TagOptions = {}): Call[] {
  if (calls.length === 0) throw new Error("no calls to send");
  return calls.map((c) => ({ ...c, data: tagData(c.data, opts) }));
}

/** EIP-5792 / smart-wallet batch (e.g. a relayed intent): each call is tagged. */
export async function sendTaggedCalls(
  sender: CallsSender,
  req: { calls: readonly Call[]; [extra: string]: unknown },
  opts: TagOptions = {},
): Promise<unknown> {
  const calls = tagCalls(req.calls, opts);
  assertNetworkAllowed(sender.chain?.id, opts.env);
  return sender.sendCalls({ ...req, calls });
}

/** ERC-4337 user operation: the suffix rides in each call of the op's callData. */
export async function sendTaggedUserOperation(
  sender: UserOpSender,
  req: { calls: readonly Call[]; [extra: string]: unknown },
  opts: TagOptions = {},
): Promise<Hash> {
  const calls = tagCalls(req.calls, opts);
  assertNetworkAllowed(sender.chain?.id, opts.env);
  return sender.sendUserOperation({ ...req, calls });
}

export interface TagVerdict {
  /** True when the tx carries our code (directly, in a user op, or in an intent). */
  ours: boolean;
  /** Decoded suffix, or null if untagged (or the RPC failed — verifyTx never throws). */
  decoded: DecodedSuffix | null;
}

/** Checks an on-chain tx for our attribution code using verifyTx. */
export async function verifyTagged(client: TxClient, hash: Hash, opts: TagOptions = {}): Promise<TagVerdict> {
  const code = resolveCode(opts);
  const decoded = await verifyTx({ client, hash });
  return { ours: decoded?.codes.includes(code) ?? false, decoded };
}

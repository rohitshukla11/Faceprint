/**
 * Browser transactions: every one goes through tagged.ts (ERC-8021 suffix with
 * the attribution code), then is checked on-chain with verifyTagged.
 */
import { getPublicClient, getWalletClient, waitForTransactionReceipt } from "wagmi/actions";
import { erc20Abi, parseEventLogs, type Address, type Hash, type Hex } from "viem";
import { faceprintRegistryAbi } from "@faceprint/chain/registry";
import { identityRegistryAbi, registeredAgentId } from "@faceprint/chain/erc8004";
import { sendTagged, verifyTagged, writeTagged, type WriteRequest } from "@faceprint/chain/tagged";
import { wagmiConfig } from "../providers";
import { NET, REGISTRY, TX_ENV } from "./config";

async function confirm(hash: Hash) {
  const receipt = await waitForTransactionReceipt(wagmiConfig, { hash });
  if (receipt.status !== "success") throw new Error(`transaction reverted: ${hash}`);
  const pub = getPublicClient(wagmiConfig);
  const tag = await verifyTagged(pub as never, hash, { env: TX_ENV }).catch(() => ({ ours: false }));
  return { receipt, tagged: tag.ours };
}

export async function write(req: WriteRequest) {
  const wc = await getWalletClient(wagmiConfig);
  const hash = await writeTagged(wc as never, req, { env: TX_ENV });
  return { hash, ...(await confirm(hash)) };
}

export async function registerLicence(a: { priceAtomic: bigint; cap: number; formats: number; dnlHash: Hex; dnlUri: string; expiry: bigint }) {
  const r = await write({ address: REGISTRY, abi: faceprintRegistryAbi as never, functionName: "registerLicence", args: [NET.token.address, a.priceAtomic, a.cap, a.formats, a.dnlHash, a.dnlUri, a.expiry] });
  const id = parseEventLogs({ abi: faceprintRegistryAbi, eventName: "LicenceRegistered", logs: r.receipt.logs })[0]?.args.licenceId;
  return { ...r, licenceId: id };
}

export const revokeLicence = (id: bigint) => write({ address: REGISTRY, abi: faceprintRegistryAbi as never, functionName: "revoke", args: [id] });

export const transferToken = (to: Address, amount: bigint) =>
  write({ address: NET.token.address, abi: erc20Abi as never, functionName: "transfer", args: [to, amount] });

export async function sendCelo(to: Address, value: bigint) {
  const wc = await getWalletClient(wagmiConfig);
  const hash = await sendTagged(wc as never, { to, value, data: "0x" }, { env: TX_ENV });
  return { hash, ...(await confirm(hash)) };
}

/** ERC-8004: the owner mints the agent's identity (a data: URI record), then sets its agentWallet. */
export async function registerIdentity(uri: string, owner: Address) {
  const r = await write({ address: NET.erc8004.identity, abi: identityRegistryAbi as never, functionName: "register", args: [uri] });
  return { ...r, agentId: registeredAgentId(r.receipt.logs, NET.erc8004.identity, owner) };
}
export const setAgentWallet = (agentId: bigint, wallet: Address, deadline: bigint, signature: Hex) =>
  write({ address: NET.erc8004.identity, abi: identityRegistryAbi as never, functionName: "setAgentWallet", args: [agentId, wallet, deadline, signature] });

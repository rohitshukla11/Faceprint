/**
 * Creator consent for reference photos: the plain-English terms shown before an
 * upload and the exact message the creator's wallet signs. Isomorphic (browser +
 * node): the dashboard builds it, the service rebuilds and verifies it.
 */
import { sha256, toBytes, type Hex } from "viem";

export type ConsentLicence = {
  licenceId: bigint; priceAtomic: bigint; tokenSymbol: string; decimals: number;
  cap: number; formats: string[]; doNotList: string[]; expiry: bigint;
};

export function consentTerms(l: ConsentLicence): string {
  const price = Number(l.priceAtomic) / 10 ** l.decimals;
  return [
    `I license my likeness (from the reference photos I upload) for AI-generated adverts under Faceprint licence #${l.licenceId}.`,
    `Price: ${price} ${l.tokenSymbol} per render, paid to me. At most ${l.cap} renders.`,
    `Formats: ${l.formats.join(", ")}. Never for: ${l.doNotList.length ? l.doNotList.join(", ") : "(no restricted categories)"}.`,
    `Valid until ${new Date(Number(l.expiry) * 1000).toISOString().slice(0, 10)} unless I revoke it earlier.`,
    `I can revoke at any time. On revoke, no new renders are made and my reference photos are deleted.`,
  ].join("\n");
}

export const mediaHash = (bytes: Uint8Array): Hex => sha256(bytes);

export function consentMessage(a: { licenceId: bigint; terms: string; imageHashes: string[]; timestamp: number; chainId: number }): string {
  return [
    "Faceprint consent",
    `Chain: eip155:${a.chainId}`,
    `Licence: #${a.licenceId}`,
    `Terms sha256: ${sha256(toBytes(a.terms))}`,
    `Images: ${a.imageHashes.join(",")}`,
    `Timestamp: ${a.timestamp}`,
  ].join("\n");
}

/** Login challenge for the dashboard and the managed-agent API (signed with the account's wallet). */
export function loginMessage(a: { address: string; chainId: number; issuedAt: number; nonce: string }): string {
  return ["Faceprint login", `Address: ${a.address}`, `Chain: eip155:${a.chainId}`, `Issued at: ${a.issuedAt}`, `Nonce: ${a.nonce}`].join("\n");
}

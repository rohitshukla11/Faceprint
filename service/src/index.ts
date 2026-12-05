/**
 * Render service (stub). Planned flow, per request:
 *   1. Verify the caller's Self Agent ID signature (per-human limit via nullifier).
 *   2. Pre-check consent on-chain: isRenderable(licenceId, format). No billed
 *      generation for a revoked / expired / capped licence.
 *   3. Do-not-list compliance check on the brief (fail closed).
 *   4. Answer 402 with x402 payment requirements; on payment, render.
 *   5. sha256 the final bytes -> renderHash; settle() via the tagged sender.
 *
 * One account type (docs/ACCOUNTS.md): a user account can be the creator of a
 * licence and also own the brand agent that pays for it. The service does not
 * refuse that; the contract records it as selfPaid and receipts say so.
 */
import { FORMAT, faceprintRegistryAbi, publicClientFor, type Format } from "@faceprint/chain";
import type { Address } from "viem";

/** How a receipt is labelled for people: self-paid renders are shown as such, never hidden. */
export function payerLabel(r: { selfPaid: boolean }): "self-paid" | "paid by brand" {
  return r.selfPaid ? "self-paid" : "paid by brand";
}

export async function preCheck(registry: Address, licenceId: bigint, format: Format): Promise<boolean> {
  return publicClientFor().readContract({
    address: registry,
    abi: faceprintRegistryAbi,
    functionName: "isRenderable",
    args: [licenceId, FORMAT[format]],
  });
}

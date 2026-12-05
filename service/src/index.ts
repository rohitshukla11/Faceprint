/**
 * Render service (stub). Planned flow, per request:
 *   1. Verify the caller's Self Agent ID signature (per-human limit via nullifier).
 *   2. Pre-check consent on-chain: isRenderable(licenceId, format). No billed
 *      generation for a revoked / expired / capped licence.
 *   3. Do-not-list compliance check on the brief (fail closed).
 *   4. Answer 402 with x402 payment requirements; on payment, render.
 *   5. sha256 the final bytes -> renderHash; settle() via the tagged sender.
 */
import { FORMAT, faceprintRegistryAbi, publicClientFor, type Format } from "@faceprint/chain";
import type { Address } from "viem";

export async function preCheck(registry: Address, licenceId: bigint, format: Format): Promise<boolean> {
  return publicClientFor().readContract({
    address: registry,
    abi: faceprintRegistryAbi,
    functionName: "isRenderable",
    args: [licenceId, FORMAT[format]],
  });
}

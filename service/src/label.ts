/**
 * Self-paid label, derived off-chain (no contract change): a render is self-paid
 * when the licence's creator is the account behind the paying agent, i.e. the
 * owner of the agent's ERC-8004 identity whose agentWallet paid, or the payer itself.
 */
import type { Address } from "viem";

export type PayerLabel = "self-paid" | "paid by brand";

export function payerLabel(a: { creator: Address; payer: Address; agentOwner?: Address }): PayerLabel {
  const same = (x?: string, y?: string) => !!x && !!y && x.toLowerCase() === y.toLowerCase();
  return same(a.creator, a.payer) || same(a.creator, a.agentOwner) ? "self-paid" : "paid by brand";
}

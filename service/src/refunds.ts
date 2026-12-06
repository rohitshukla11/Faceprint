/**
 * Escrow refunds the service owes: when a paid job can't be delivered (the video model failed or timed out), the
 * job is not settled, and the service calls FaceprintRegistry.refund(jobId) itself as soon as the registry allows
 * (REFUND_DELAY after payment, or at once if consent ended). The payer can also call refund(jobId) directly.
 * Pending refunds are persisted in the store; sweep() runs every minute.
 */
import { REFUND_DELAY_SECONDS } from "@faceprint/chain";
import type { Hash, Hex } from "viem";
import type { ServiceChain } from "./chain.js";
import type { Store } from "./store.js";

export type PendingRefund = { jobId: Hex; availableAt: number; reason: string; licenceId: string };

export class RefundQueue {
  constructor(private readonly store: Store, private readonly chain: ServiceChain, private readonly now: () => number = Date.now) {}

  async pending() { return (await this.store.get<PendingRefund[]>("refunds:pending")) ?? []; }

  /** Queue a refund; returns when it becomes possible. paidAt is the JobPaid block time (unix seconds). */
  async schedule(jobId: Hex, paidAt: number, licenceId: bigint, reason: string): Promise<PendingRefund> {
    const r: PendingRefund = { jobId, availableAt: paidAt + REFUND_DELAY_SECONDS, reason, licenceId: licenceId.toString() };
    const l = await this.pending();
    if (!l.some((x) => x.jobId === jobId)) await this.store.set("refunds:pending", [...l, r]);
    await this.store.log("refunds", { ...r, state: "scheduled", at: new Date(this.now()).toISOString() });
    return r;
  }

  /** Refund every job that is due; jobs already settled or refunded are dropped. */
  async sweep(): Promise<{ jobId: Hex; tx?: Hash; dropped?: string; error?: string }[]> {
    const out: { jobId: Hex; tx?: Hash; dropped?: string; error?: string }[] = [];
    const keep: PendingRefund[] = [];
    for (const r of await this.pending()) {
      if (r.availableAt * 1000 > this.now()) { keep.push(r); continue; }
      try {
        const state = await this.chain.jobState(r.jobId);
        if (state !== "Paid") { out.push({ jobId: r.jobId, dropped: state }); continue; }
        const tx = await this.chain.refund(r.jobId);
        out.push({ jobId: r.jobId, tx });
        await this.store.log("refunds", { ...r, state: "refunded", tx, at: new Date(this.now()).toISOString() });
      } catch (e) {
        keep.push(r);
        out.push({ jobId: r.jobId, error: (e as Error).message.split("\n")[0] });
      }
    }
    await this.store.set("refunds:pending", keep);
    return out;
  }
}

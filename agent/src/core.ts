/**
 * The brand agent's render flow, with no file or env reads: the CLI (local keys)
 * and the service's managed agents (keys held by the service) both call it.
 *
 *   1. POST /render signed with the agent's Self Agent ID key   → "self"
 *   2. 402 PAYMENT-REQUIRED                                       → "quote"
 *   3. pay: escrow from the account's Altana wallet with the
 *      agent's session key, or x402 exact from a plain wallet     → "pay"
 *   4. retry with PAYMENT-SIGNATURE: image + receipt              → "render", "receipt"
 *
 * onStep reports each step as it happens (the dashboard streams them).
 */
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { BuilderCodeClientExtension } from "@x402/extensions/builder-code";
import { encodeFunctionData, erc20Abi, type Address, type Hex, type LocalAccount } from "viem";
import { faceprintRegistryAbi, type ChainName } from "@faceprint/chain";
import { altanaClient, altanaErrorOf, executeAsSession, type AltanaSession } from "@faceprint/chain/altana";

export const ESCROW_SCHEME = "faceprint-escrow";

export type StepName = "self" | "quote" | "pay" | "render" | "video" | "receipt";
export type Step = { step: StepName; state: "running" | "ok" | "fail"; detail: string; data?: Record<string, unknown> };

export type RequestSigner = { address: string; signRequest(method: string, url: string, body?: string): Promise<Record<string, string>> };

export type Payment =
  | { kind: "escrow"; chain: ChainName; registry: Address; session: AltanaSession; env?: Record<string, string | undefined> }
  | { kind: "exact"; account: LocalAccount; attributionCode?: string }
  | { kind: "none" };

export type CoreArgs = {
  endpoint: string;
  licenceId: string | number;
  format: string;
  prompt: string;
  /** "video": the licensed image becomes the first frame of a 4 s 9:16 clip (price × the licence's video multiplier) */
  media?: "image" | "video";
  /** the agent's Self Agent ID request signer; omit for an anonymous bot */
  self?: RequestSigner;
  erc8004AgentId?: string | number;
  pay: Payment;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  onStep?: (s: Step) => void;
};

export type CoreResult = {
  status: number;
  body: any;
  step: "request" | "pay" | "retry";
  payTx?: Hex;
  paymentRequiredIssued?: boolean;
};

export async function runRender(a: CoreArgs): Promise<CoreResult> {
  const doFetch = a.fetch ?? ((u, i) => fetch(u, i));
  const emit = (s: Step) => a.onStep?.(s);
  const media = a.media ?? "image";
  let previewId: string | undefined;
  const bodyOf = () => JSON.stringify({ licenceId: Number(a.licenceId), format: a.format, prompt: a.prompt, ...(media === "video" ? { media } : {}), ...(previewId ? { previewId } : {}) });
  let body = bodyOf();

  const post = async (extra: Record<string, string> = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json", ...extra };
    if (a.erc8004AgentId !== undefined) headers["x-faceprint-agent-id"] = String(a.erc8004AgentId);
    if (a.self) Object.assign(headers, await a.self.signRequest("POST", a.endpoint, body)); // fresh signature per request
    return doFetch(a.endpoint, { method: "POST", headers, body });
  };
  const read = async (res: Response) => {
    const out = await res.json().catch(() => ({}));
    const pr = res.headers.get("PAYMENT-RESPONSE");
    if (pr) out.paymentResponse = decodePaymentResponseHeader(pr);
    return out;
  };

  emit({ step: "self", state: "running", detail: a.self ? `signing with Self agent ${a.self.address}` : "no Self Agent ID (anonymous)" });
  const first = await post();
  const issued = first.headers.has("PAYMENT-REQUIRED");
  if (first.status !== 402) {
    const out = await read(first);
    if (out.error === "unverified_agent") emit({ step: "self", state: "fail", detail: `refused: ${out.reason ?? "unverified agent"}`, data: out });
    else emit({ step: "self", state: first.ok ? "ok" : "fail", detail: first.ok ? "ok" : `${first.status} ${out.error ?? ""} ${out.reason ?? ""}`.trim(), data: out });
    return { status: first.status, body: out, step: "request", paymentRequiredIssued: issued };
  }
  emit({ step: "self", state: "ok", detail: "Self Agent ID verified (adult human, OFAC check)" });

  const renderRunning = () => {
    if (previewId) emit({ step: "video", state: "running", detail: "fetching the motion preview" });
    else if (media === "video") {
      emit({ step: "render", state: "running", detail: "rendering the licensed image (the video's first frame)" });
      emit({ step: "video", state: "running", detail: "generating video…" });
    } else emit({ step: "render", state: "running", detail: "rendering" });
  };
  return payFor(decodePaymentRequiredHeader(first.headers.get("PAYMENT-REQUIRED")!) as PaymentRequired);

  async function payFor(required: PaymentRequired): Promise<CoreResult> {
  if (a.pay.kind === "none") {
    emit({ step: "quote", state: "ok", detail: `402: ${required.accepts.map((x) => x.scheme).join(", ")}` });
    return { status: 402, body: required, step: "request", paymentRequiredIssued: true };
  }

  if (a.pay.kind === "exact") {
    // standard x402 v2 "exact": an EIP-3009 USDC authorization from a plain wallet; the
    // facilitator settles it, then the service pays the creator (settleDirect)
    const exact = required.accepts.find((x) => x.scheme === "exact") as PaymentRequirements | undefined;
    if (!exact) {
      emit({ step: "quote", state: "fail", detail: "no exact offer" });
      return { status: 402, step: "request", body: { error: "no_exact_offer", accepts: required.accepts.map((x) => x.scheme) } };
    }
    emit({ step: "quote", state: "ok", detail: `402: exact ${exact.amount} atomic to ${exact.payTo}`, data: { scheme: "exact", amount: exact.amount, asset: exact.asset } });
    emit({ step: "pay", state: "running", detail: `signing an EIP-3009 authorization from ${a.pay.account.address}` });
    const client = new x402Client((_v, reqs) => reqs.find((r) => r.scheme === "exact") ?? reqs[0]!);
    registerExactEvmScheme(client, { signer: a.pay.account, networks: [exact.network] });
    if (a.pay.attributionCode) client.registerExtension(new BuilderCodeClientExtension(a.pay.attributionCode));
    const payload = await client.createPaymentPayload({ ...required, accepts: [exact] });
    emit({ step: "pay", state: "ok", detail: "authorization signed; the facilitator settles on retry" });
    renderRunning();
    return finish(await post({ "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payload) }));
  }

  const escrow = required.accepts.find((x) => x.scheme === ESCROW_SCHEME) as PaymentRequirements | undefined;
  if (!escrow) {
    emit({ step: "quote", state: "fail", detail: "no escrow offer (send an ERC-8004 agent id)" });
    return { status: 402, step: "request", body: { error: "no_escrow_offer", accepts: required.accepts.map((x) => x.scheme) } };
  }
  const { jobId, licenceId, format, registry, expiresAt } = escrow.extra as { jobId: Hex; licenceId: string; format: number; registry: Address; expiresAt: number };
  if (registry.toLowerCase() !== a.pay.registry.toLowerCase()) throw new Error(`402 names registry ${registry}, expected ${a.pay.registry}`);
  const amount = BigInt(escrow.amount);
  emit({ step: "quote", state: "ok", detail: `402: escrow job ${jobId.slice(0, 10)}… ${amount} atomic, pay by ${new Date(expiresAt * 1000).toISOString().slice(11, 19)} UTC`, data: { scheme: ESCROW_SCHEME, amount: escrow.amount, jobId } });

  // pay from the account's Altana wallet with the agent's session key (allowlist + daily cap enforced on-chain)
  emit({ step: "pay", state: "running", detail: `Altana session pays from ${a.pay.session.walletAddress}: token.approve + registry.pay` });
  const calls = [
    { to: escrow.asset as Address, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [registry, amount] }) },
    { to: registry, data: encodeFunctionData({ abi: faceprintRegistryAbi, functionName: "pay", args: [BigInt(licenceId), jobId, amount, format] }) },
  ];
  let payTx: Hex | undefined;
  try {
    const x = await executeAsSession(altanaClient(a.pay.chain, a.pay.env), a.pay.session, calls, a.pay.env);
    payTx = x.transactionHash as Hex | undefined;
    if (x.status !== "CONFIRMED" || !payTx) {
      emit({ step: "pay", state: "fail", detail: `not confirmed: ${x.status}` });
      return { status: 0, step: "pay", body: { error: "pay_not_confirmed", status: x.status }, payTx };
    }
  } catch (e) {
    const err = altanaErrorOf(e);
    const statement = err?.statement ?? (e as Error).message.slice(0, 300);
    emit({ step: "pay", state: "fail", detail: `blocked by the account: ${err?.code ?? ""} ${statement}`.trim() });
    return { status: 0, step: "pay", body: { error: "pay_blocked", code: err?.code, statement } };
  }
  emit({ step: "pay", state: "ok", detail: `paid ${amount} atomic into escrow`, data: { payTx } });
  renderRunning();
  const header = encodePaymentSignatureHeader({ x402Version: 2, accepted: escrow, payload: { jobId, txHash: payTx } } as PaymentPayload);
  return finish(await post({ "PAYMENT-SIGNATURE": header }), payTx);
  }

  async function finish(res: Response, tx?: Hex): Promise<CoreResult> {
    const out = await read(res);
    // the video model refused: nothing was settled; pay the image price once more for a motion preview
    if (res.status === 402 && out.fallback?.previewId && !previewId) {
      emit({ step: "render", state: "ok", detail: "licensed image rendered (first frame)" });
      emit({ step: "video", state: "fail", detail: `the video model refused: ${String(out.fallback.reason ?? "").slice(0, 160)}. Not charged; a motion preview (not AI video) is offered at the image price`, data: out.fallback });
      previewId = String(out.fallback.previewId);
      body = bodyOf();
      return payFor(decodePaymentRequiredHeader(res.headers.get("PAYMENT-REQUIRED")!) as PaymentRequired);
    }
    if (res.ok) {
      if (!previewId) emit({ step: "render", state: "ok", detail: `${out.receipt?.renderer ?? "rendered"}${out.receipt?.renderCostUsd ? `, $${out.receipt.renderCostUsd}` : ""}` });
      if (out.video) emit({ step: "video", state: "ok", detail: `${out.receipt?.media === "motion-preview" ? "motion preview, not AI video" : `${out.receipt?.videoModel ?? "video"}${out.receipt?.videoCostUsd ? `, $${out.receipt.videoCostUsd}` : ""}`}`, data: { video: out.video } });
      emit({ step: "receipt", state: "ok", detail: `${out.receipt?.label ?? ""} · settle ${out.receipt?.txHash ?? ""}`, data: { receipt: out.receipt } });
    } else {
      const failed = media === "video" && (out.error === "video_failed" || out.error === "video_capacity") ? "video" : "render";
      if (failed === "video") emit({ step: "render", state: "ok", detail: "licensed image rendered (first frame)" });
      const refund = out.refund?.how ? ` · ${out.charged === false ? "not charged: " : ""}${out.refund.how}` : "";
      emit({ step: failed, state: "fail", detail: `${res.status} ${out.error ?? ""} ${out.reason ?? ""}`.trim() + refund, data: out });
    }
    return { status: res.status, body: out, step: "retry", payTx: tx };
  }
}

/**
 * POST /render {licenceId, format, prompt, media?: "image" | "video", previewId?}
 *
 *   1. Self check            → 403 unverified_agent
 *   2. per-human quota       → 429 quota_exceeded
 *   3. licence terms         → 404 not_found | 403 revoked | expired | out_of_terms
 *   4. x402 v2, two schemes  → 402 with PAYMENT-REQUIRED
 *        exact             (Celo facilitator) → service pays the creator via settleDirect
 *        faceprint-escrow  (agent pays FaceprintRegistry.pay from its Altana wallet) → settle
 *   5. render (mock unless RENDER_REAL=1); for media "video" the rendered image is then the first frame of a 4 s
 *      9:16 clip (video.ts). Video must be allowed in the licence data document and costs price × its multiplier.
 *        model refuses   → nothing settled; a new 402 offers a "motion preview" (ffmpeg, not AI video) at the image
 *                          price, retried with {previewId}
 *        error / timeout → nothing settled; an escrow job is refunded (refunds.ts)
 *   6. receipt: renderHash = keccak256(image or MP4 bytes), promptHash = keccak256(prompt), label
 *
 * Every refusal is logged (store stream "refusals") for the demo.
 */
import { Hono, type Context } from "hono";
import {
  FORMAT, NETWORKS, REFUND_DELAY_SECONDS, loadDoNotList, promptHashOf, promptViolations, videoPrice, videoTermsOf, type Format,
} from "@faceprint/chain";
import { declareBuilderCodeExtension } from "@x402/extensions/builder-code";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired, PaymentRequirements, SettleResponse, VerifyResponse } from "@x402/core/types";
import { encodeAbiParameters, keccak256, toHex, type Address, type Hash, type Hex } from "viem";
import { randomBytes } from "node:crypto";
import type { ServiceConfig } from "./config.js";
import type { LicenceView, ServiceChain } from "./chain.js";
import type { Renderer } from "./renderer.js";
import { RenderCapError } from "./renderer.js";
import { payerLabel } from "./label.js";
import type { AgentVerifier, VerifiedAgent } from "./self.js";
import { SECONDS_TO_END_OF_DAY, utcDay, type Store } from "./store.js";
import type { MediaVault } from "./media.js";
import type { Auth } from "./auth.js";
import { mountAuth, mountMedia } from "./mediaRoutes.js";
import { cors } from "hono/cors";
import { mountBrand, type BrandDeps } from "./brand.js";
import {
  PREVIEW_LABEL, VIDEO_LABEL, VIDEO_SECONDS, VideoCapError, VideoRefusedError, motionPreview, type VideoBudget, type VideoGenerator, type VideoOutput,
} from "./video.js";
import { LocalVideoStore, sniffMime, type VideoStore } from "./videoStore.js";
import type { RefundQueue } from "./refunds.js";

export interface VideoDeps {
  generator: VideoGenerator;
  budget: VideoBudget;
  store: VideoStore;
  refunds: RefundQueue;
  /** rendered images, kept privately so receipts can show them (deleted on revoke like videos) */
  images?: VideoStore;
}

/** A motion preview waiting for its (image-price) payment after the video model refused. */
interface PendingPreview {
  selfAgentId: string; licenceId: string; promptHash: Hex; reason: string;
  imageBase64: string; imageMime: string; renderer: string; mp4Base64: string;
}

export const ESCROW_SCHEME = "faceprint-escrow";
export const AGENT_ID_HEADER = "x-faceprint-agent-id";
const RENDER_STATUS_ERRORS: Record<number, { status: 403 | 404; error: string; reason?: string }> = {
  1: { status: 404, error: "not_found" },
  2: { status: 403, error: "revoked" },
  3: { status: 403, error: "expired" },
  4: { status: 403, error: "out_of_terms", reason: "render_cap_reached" },
  5: { status: 403, error: "out_of_terms", reason: "format_not_allowed" },
};

export interface Facilitator {
  verify(p: PaymentPayload, r: PaymentRequirements): Promise<VerifyResponse>;
  settle(p: PaymentPayload, r: PaymentRequirements): Promise<SettleResponse>;
}

export interface Deps {
  config: ServiceConfig;
  chain: ServiceChain;
  verifier: AgentVerifier;
  renderer: Renderer;
  store: Store;
  facilitator: Facilitator;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** encrypted reference photos + account login; optional (tests and minimal deployments run without) */
  media?: MediaVault;
  auth?: Auth;
  /** how often POST /media/:id/revoked re-reads a licence the RPC does not yet show as revoked (default 6) */
  revokeRetries?: number;
  /** managed brand agents, creator views, verify, anon demo (needs auth) */
  brand?: Omit<BrandDeps, "app" | "config" | "store" | "auth" | "selfFetch" | "media" | "videos" | "images">;
  /** dashboard origins allowed by CORS (default http://localhost:3000) */
  webOrigins?: string[];
  /** video renders (off when absent) */
  video?: VideoDeps;
}

export interface EscrowQuote {
  jobId: Hex;
  selfAgentId: string;
  erc8004AgentId: string;
  agentWallet: Address;
  licenceId: string;
  format: number;
  amount: string;
  token: Address;
  promptHash: Hex;
  expiresAt: number;
  media?: "image" | "video";
  previewId?: string;
}

type Media = "image" | "video";
interface RenderRequest { licenceId: bigint; format: Format; prompt: string; media: Media; previewId?: string }

function parseBody(raw: string): RenderRequest | string {
  let b: { licenceId?: unknown; format?: unknown; prompt?: unknown; media?: unknown; previewId?: unknown };
  try { b = JSON.parse(raw); } catch { return "body must be JSON"; }
  if (typeof b.licenceId !== "number" && typeof b.licenceId !== "string") return "licenceId required";
  if (!/^[0-9]+$/.test(String(b.licenceId))) return "licenceId must be a positive integer";
  if (typeof b.format !== "string" || !(b.format in FORMAT)) return `format must be one of ${Object.keys(FORMAT).join(", ")}`;
  if (typeof b.prompt !== "string" || b.prompt.trim().length === 0 || b.prompt.length > 1000) return "prompt must be 1-1000 characters";
  const media = b.media ?? "image";
  if (media !== "image" && media !== "video") return "media must be image or video";
  if (media === "video" && b.format !== "9:16") return "video is 9:16 only";
  if (b.previewId !== undefined && (media !== "video" || typeof b.previewId !== "string" || !/^[0-9a-f]{32}$/.test(b.previewId))) return "previewId is a 32-hex id from a video 402";
  return { licenceId: BigInt(String(b.licenceId)), format: b.format as Format, prompt: b.prompt, media, ...(b.previewId ? { previewId: b.previewId as string } : {}) };
}

const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

export function createApp(deps: Deps) {
  const { config, chain, verifier, renderer, store, facilitator } = deps;
  const now = deps.now ?? (() => Date.now());
  const net = NETWORKS[config.chain];
  const network = `eip155:${net.chainId}` as const;
  // BASE_PATH (e.g. /api behind the website's proxy): routes live under it and the Self signature covers it
  const app = (config.basePath ? new Hono().basePath(config.basePath) : new Hono()) as Hono;
  app.onError((e, c) => {
    const first = (e.message ?? String(e)).split("\n")[0] ?? "";
    console.error(`error ${c.req.method} ${c.req.path}: ${first}`);
    return c.json({ error: "internal", reason: first.slice(0, 200) }, 500);
  });

  async function refuse(c: Context, status: 400 | 402 | 403 | 404 | 409 | 429 | 502, body: Record<string, unknown>, ctx: Record<string, unknown> = {}) {
    const entry = { status, ...body, ...ctx };
    console.log(`refused ${status} ${JSON.stringify(json(entry))}`);
    await store.log("refusals", json(entry)).catch(() => {});
    return c.json(json(body), status);
  }

  app.use("*", cors({ origin: deps.webOrigins ?? ["http://localhost:3000"], allowHeaders: ["content-type", "authorization"], allowMethods: ["GET", "POST", "DELETE", "OPTIONS"] }));
  if (deps.auth) mountAuth(app, deps.auth);
  if (deps.media && deps.auth) mountMedia(app, { config, chain, store, media: deps.media, auth: deps.auth, now, revokeRetries: deps.revokeRetries });

  if (deps.brand && deps.auth)
    mountBrand({ ...deps.brand, app, config, store, auth: deps.auth, media: deps.media, videos: deps.video?.store, images: deps.video?.images, selfFetch: (url, init) => Promise.resolve(app.fetch(new Request(url, init))) });

  app.get("/health", (c) => c.json({ ok: true, chain: config.chain, registry: config.registry, service: chain.serviceAddress, renderer: renderer.name }));

  /** How other agents call this service. */
  app.get("/.well-known/faceprint.json", (c) =>
    c.json({
      name: "faceprint-service",
      endpoint: `${config.publicUrl}/render`,
      method: "POST",
      body: { licenceId: "uint", format: Object.keys(FORMAT), prompt: "string (<=1000)", media: "image (default) | video (9:16, 4 s, price × the licence's video multiplier)" },
      auth: `Self Agent ID request signature (x-self-agent-signature, x-self-agent-timestamp), agent registered with Self on eip155:${NETWORKS[config.selfChain].chainId} (registry ${NETWORKS[config.selfChain].self.registry}); adult human, OFAC name check`,
      identity: `${AGENT_ID_HEADER}: your ERC-8004 agentId on ${net.erc8004.identity} (owner must be your Self human; its agentWallet pays escrow)`,
      payment: { x402Version: 2, schemes: ["exact", ESCROW_SCHEME], network, registry: config.registry },
      quota: `${config.quotaPerHumanPerDay} renders per human per UTC day`,
    }),
  );

  app.post("/render", async (c) => {
    const raw = await c.req.text();
    const headers = c.req.header();
    const url = new URL(c.req.url);
    const parsed = parseBody(raw);
    if (typeof parsed === "string") return refuse(c, 400, { error: "bad_request", reason: parsed });
    const { licenceId, format, prompt, media } = parsed;
    const formatBit = FORMAT[format];
    const promptHash = promptHashOf(prompt);
    const ctx: Record<string, unknown> = { licenceId, format, media };

    // 1. Self
    const check = await verifier.verify({ method: "POST", url: url.pathname + url.search, body: raw, headers });
    if (!check.ok) return refuse(c, 403, { error: "unverified_agent", reason: check.reason }, { ...ctx, agent: headers["x-self-agent-address"] });
    const agent: VerifiedAgent = check.agent;
    Object.assign(ctx, { selfAgentId: agent.selfAgentId, human: agent.human });

    // the agent's ERC-8004 identity must belong to the same human; its agentWallet is who pays escrow
    let erc8004AgentId: bigint | undefined;
    let agentWallet: Address | undefined;
    const idHeader = headers[AGENT_ID_HEADER];
    if (idHeader) {
      if (!/^[0-9]+$/.test(idHeader)) return refuse(c, 400, { error: "bad_request", reason: `${AGENT_ID_HEADER} must be an integer` }, ctx);
      erc8004AgentId = BigInt(idHeader);
      const owner = await chain.erc8004Owner(erc8004AgentId);
      if (!eq(owner, agent.human)) return refuse(c, 403, { error: "agent_identity_mismatch", reason: "ERC-8004 agent is not owned by this agent's Self human" }, { ...ctx, erc8004AgentId, owner });
      agentWallet = (await chain.erc8004AgentWallet(erc8004AgentId)) ?? owner;
    }

    // 2. quota per human (all of that human's agents)
    const quotaKey = `quota:${agent.nullifier}:${utcDay(new Date(now()))}`;
    const used = (await store.get<number>(quotaKey)) ?? 0;
    if (used >= config.quotaPerHumanPerDay) return refuse(c, 429, { error: "quota_exceeded", limit: config.quotaPerHumanPerDay, used }, ctx);

    // 3. licence terms
    const status = await chain.renderStatus(licenceId, formatBit);
    if (status !== 0) {
      const e = RENDER_STATUS_ERRORS[status] ?? { status: 403 as const, error: "out_of_terms", reason: `status_${status}` };
      // a revoked licence's reference photos must not outlive it
      if (status === 2 && deps.media) await deps.media.purge(licenceId, "revoked (render refused)").catch(() => {});
      return refuse(c, e.status, { error: e.error, ...(e.reason ? { reason: e.reason } : {}) }, ctx);
    }
    const licence = await chain.getLicence(licenceId);
    let doc;
    try {
      doc = await loadDoNotList(licence.doNotListURI, licence.doNotListHash, deps.fetchImpl);
    } catch (e) {
      return refuse(c, 403, { error: "out_of_terms", reason: "do_not_list_unverifiable" }, { ...ctx, detail: (e as Error).message });
    }
    const violations = promptViolations(prompt, doc);
    if (violations.length) return refuse(c, 403, { error: "out_of_terms", reason: "do_not_list", matched: violations }, ctx);

    // video: allowed by the licence data document (hashed on-chain); price × its multiplier
    let amount = licence.pricePerRender;
    let preview: PendingPreview | undefined;
    if (media === "video") {
      if (!deps.video || config.videoEnabled === false) return refuse(c, 403, { error: "out_of_terms", reason: "video_unavailable" }, ctx);
      const terms = videoTermsOf(doc);
      if (!terms.allowed) return refuse(c, 403, { error: "out_of_terms", reason: "video_not_allowed" }, ctx);
      if (parsed.previewId) {
        preview = await store.get<PendingPreview>(`preview:${parsed.previewId}`);
        if (!preview || preview.selfAgentId !== agent.selfAgentId.toString() || preview.licenceId !== licenceId.toString() || preview.promptHash !== promptHash)
          return refuse(c, 404, { error: "preview_not_found", reason: "unknown, expired, or for another agent, licence or prompt" }, ctx);
        // a motion preview costs the image price only
      } else {
        amount = videoPrice(licence.pricePerRender, terms.multiplier);
        if (deps.video.generator.billable) {
          const why = await deps.video.budget.refusal(deps.video.generator.estimateUsdMicros);
          if (why) return refuse(c, 429, { error: "video_capacity", reason: why }, ctx);
        }
      }
    }

    // 4. payment
    const exactReq = exactRequirements(licence, amount);
    const sig = headers["payment-signature"];
    const quoteArgs = { licenceId, formatBit, promptHash, licence, agent, erc8004AgentId, agentWallet };
    if (!sig) return paymentRequired(c, { ...quoteArgs, exactReq, amount, media, previewId: parsed.previewId });

    let payload: PaymentPayload;
    try { payload = decodePaymentSignatureHeader(sig); } catch { return refuse(c, 400, { error: "bad_request", reason: "PAYMENT-SIGNATURE is not valid x402 v2" }, ctx); }

    const renderHashBox: { value?: Hex } = {};
    let pay: {
      scheme: string; payer: Address; amount: bigint; settleTx: (paymentTx?: Hash) => Promise<Hash>; cleanup?: () => Promise<void>; facilitatorSettle?: () => Promise<SettleResponse>;
      escrow?: { jobId: Hex; paidAt: number };
    };
    if (payload.accepted?.scheme === "exact") {
      if (!exactReq) return refuse(c, 402, { error: "payment_invalid", reason: "exact scheme not offered for this licence token" }, ctx);
      const a = payload.accepted;
      if (a.amount !== exactReq.amount || !eq(a.payTo, exactReq.payTo) || !eq(a.asset, exactReq.asset) || a.network !== exactReq.network)
        return refuse(c, 402, { error: "payment_invalid", reason: "accepted requirements do not match the offer" }, ctx);
      const v = await facilitator.verify(payload, exactReq).catch((e: Error) => ({ isValid: false, invalidReason: e.message }) as VerifyResponse);
      if (!v.isValid) return refuse(c, 402, { error: "payment_invalid", reason: v.invalidReason ?? "facilitator rejected" }, ctx);
      const payer = v.payer as Address;
      if (![agentWallet, agent.agentAddress, agent.human].some((x) => eq(x, payer)))
        return refuse(c, 403, { error: "payer_not_bound", reason: "payer must be the agent's ERC-8004 agentWallet, its Self key, or its human" }, { ...ctx, payer });
      pay = {
        scheme: "exact", payer, amount: BigInt(exactReq.amount),
        facilitatorSettle: () => facilitator.settle(payload, exactReq),
        settleTx: (paymentTx) => chain.settleDirect(licenceId, payer, BigInt(exactReq.amount), renderHashBox.value!, promptHash, formatBit, paymentTx),
      };
    } else if (payload.accepted?.scheme === ESCROW_SCHEME) {
      const p = payload.payload as { jobId?: Hex; txHash?: Hash };
      if (!p?.jobId || !p?.txHash) return refuse(c, 400, { error: "bad_request", reason: "escrow payload needs jobId and txHash" }, ctx);
      const quote = await store.get<EscrowQuote>(`quote:${p.jobId}`);
      if (!quote) return refuse(c, 402, { error: "escrow_invalid", reason: "unknown_job" }, { ...ctx, jobId: p.jobId });
      if (quote.selfAgentId !== agent.selfAgentId.toString()) return refuse(c, 403, { error: "escrow_invalid", reason: "job_bound_to_another_agent" }, { ...ctx, jobId: p.jobId });
      if (quote.licenceId !== licenceId.toString() || quote.format !== formatBit || quote.promptHash !== promptHash
        || (quote.media ?? "image") !== media || (quote.previewId ?? "") !== (parsed.previewId ?? "") || BigInt(quote.amount) !== amount)
        return refuse(c, 402, { error: "escrow_invalid", reason: "request_differs_from_quote" }, { ...ctx, jobId: p.jobId });
      const ev = await chain.findJobPaid(p.txHash, p.jobId);
      if (!ev) return refuse(c, 402, { error: "escrow_invalid", reason: "no_job_paid_event" }, { ...ctx, jobId: p.jobId, txHash: p.txHash });
      if (ev.amount < BigInt(quote.amount)) return refuse(c, 402, { error: "escrow_invalid", reason: "underpaid" }, { ...ctx, jobId: p.jobId });
      if (ev.licenceId !== licenceId || ev.format !== formatBit) return refuse(c, 402, { error: "escrow_invalid", reason: "event_differs_from_quote" }, { ...ctx, jobId: p.jobId });
      const walletNow = erc8004AgentId !== undefined ? agentWallet : undefined;
      if (!eq(ev.payer, quote.agentWallet) || !eq(ev.payer, walletNow))
        return refuse(c, 403, { error: "escrow_invalid", reason: "payer_not_agent_wallet" }, { ...ctx, jobId: p.jobId, payer: ev.payer, agentWallet: walletNow });
      if (Number(ev.blockTimestamp) > quote.expiresAt) return refuse(c, 402, { error: "escrow_invalid", reason: "quote_expired", refund: "call refund(jobId) on the registry" }, { ...ctx, jobId: p.jobId });
      if ((await chain.jobState(p.jobId)) !== "Paid") return refuse(c, 409, { error: "escrow_invalid", reason: "job_not_open" }, { ...ctx, jobId: p.jobId });
      if (!(await store.setIfAbsent(`used:${p.jobId}`, true, 7 * 86400))) return refuse(c, 409, { error: "escrow_invalid", reason: "job_already_used" }, { ...ctx, jobId: p.jobId });
      const jobId = p.jobId;
      pay = {
        scheme: ESCROW_SCHEME, payer: ev.payer, amount: ev.amount,
        settleTx: () => chain.settle(jobId, renderHashBox.value!, promptHash),
        cleanup: () => store.del(`used:${jobId}`),
        escrow: { jobId, paidAt: Number(ev.blockTimestamp) },
      };
    } else {
      return refuse(c, 402, { error: "payment_invalid", reason: `unsupported scheme ${payload.accepted?.scheme}` }, ctx);
    }

    // 5. render: the licensed image first; for a video it becomes the clip's first frame
    let image: { bytes: Uint8Array; mime: string; renderer: string; costUsdMicros?: number };
    let video: VideoOutput | undefined;
    let kind: "image" | "video" | "motion-preview" = "image";
    if (preview) {
      image = { bytes: new Uint8Array(Buffer.from(preview.imageBase64, "base64")), mime: preview.imageMime, renderer: preview.renderer };
      video = { bytes: new Uint8Array(Buffer.from(preview.mp4Base64, "base64")), mime: "video/mp4", model: "ffmpeg motion preview", seconds: VIDEO_SECONDS };
      kind = "motion-preview";
    } else {
      try {
        const references = deps.media ? await deps.media.references(licenceId) : [];
        image = await renderer.render({ licenceId, format, prompt, references });
      } catch (e) {
        await pay.cleanup?.();
        if (e instanceof RenderCapError) return refuse(c, 429, { error: "render_capacity", reason: e.message }, ctx);
        return refuse(c, 502, { error: "render_failed", reason: (e as Error).message.slice(0, 200) }, ctx);
      }
      if (media === "video") {
        const v = deps.video!;
        let reservation: { day: string; estimate: number } | undefined;
        try {
          if (v.generator.billable) reservation = await v.budget.reserve(v.generator.estimateUsdMicros);
          // only the rendered ad image goes to the video model, never a reference photo
          video = await v.generator.generate({ image: image.bytes, mime: image.mime, brief: prompt });
          if (reservation) await v.budget.settle(reservation, video.costUsdMicros ?? reservation.estimate);
          kind = "video";
        } catch (e) {
          // no settle: an exact authorization is simply never settled; an escrow job is refunded
          await pay.cleanup?.();
          const msg = (e as Error).message.slice(0, 200);
          const r = pay.escrow ? await v.refunds.schedule(pay.escrow.jobId, pay.escrow.paidAt, licenceId, msg) : undefined;
          const notCharged = {
            charged: false,
            ...(r
              ? { refund: { jobId: r.jobId, availableAt: r.availableAt, how: "not settled; the service calls FaceprintRegistry.refund(jobId) as soon as the registry allows it (the payer may call it too)" } }
              : { refund: { how: "not settled: the payment authorization was never submitted, nothing moved" } }),
          };
          if (e instanceof VideoCapError) return refuse(c, 429, { error: "video_capacity", reason: msg, ...notCharged }, ctx);
          if (e instanceof VideoRefusedError) {
            const mp4 = await motionPreview({ image: image.bytes, mime: image.mime });
            const previewId = randomBytes(16).toString("hex");
            await store.set(`preview:${previewId}`, {
              selfAgentId: agent.selfAgentId.toString(), licenceId: licenceId.toString(), promptHash, reason: msg,
              imageBase64: Buffer.from(image.bytes).toString("base64"), imageMime: image.mime, renderer: image.renderer, mp4Base64: Buffer.from(mp4).toString("base64"),
            } satisfies PendingPreview, 3600);
            console.log(`video refused, motion preview offered ${JSON.stringify(json({ ...ctx, previewId, reason: msg }))}`);
            return paymentRequired(c, {
              ...quoteArgs, exactReq: exactRequirements(licence, licence.pricePerRender), amount: licence.pricePerRender, media: "video", previewId,
              fallback: { kind: "motion-preview", label: PREVIEW_LABEL, reason: msg, video: notCharged, retry: "same request with {previewId}, paying the image price" },
            });
          }
          return refuse(c, 502, { error: "video_failed", reason: msg, ...notCharged }, ctx);
        }
      }
    }
    renderHashBox.value = keccak256(video ? video.bytes : image.bytes);
    // keep the image (the render, or the video's first frame under the video's renderHash) for the receipts; a storage
    // failure doesn't fail a paid render: the image is in this response either way
    await deps.video?.images?.put(licenceId, renderHashBox.value, image.bytes).catch((e: Error) => console.log(`image not stored: ${e.message}`));
    if (video) {
      try {
        await deps.video!.store.put(licenceId, renderHashBox.value, video.bytes);
      } catch (e) {
        await pay.cleanup?.();
        return refuse(c, 502, { error: "storage_failed", reason: (e as Error).message.slice(0, 200) }, ctx);
      }
    }

    // 6. settle on-chain, then answer
    let paymentTx: string | undefined;
    if (pay.facilitatorSettle) {
      const s = await pay.facilitatorSettle().catch((e: Error) => ({ success: false, errorReason: e.message }) as SettleResponse);
      if (!s.success) return refuse(c, 502, { error: "settlement_failed", reason: s.errorReason ?? "facilitator settle failed" }, ctx);
      paymentTx = s.transaction;
    }
    let txHash: Hash;
    try {
      txHash = await pay.settleTx(paymentTx as Hash | undefined);
    } catch (e) {
      await pay.cleanup?.();
      return refuse(c, 502, { error: "settle_failed", reason: (e as Error).message.slice(0, 200), paymentTx }, ctx);
    }
    await store.incrBy(quotaKey, 1, SECONDS_TO_END_OF_DAY(new Date(now())));
    const label = payerLabel({ creator: licence.creator, payer: pay.payer, agentOwner: agent.human });
    const receipt = {
      txHash, paymentTx, scheme: pay.scheme, licenceId, amount: pay.amount, token: licence.token, format,
      renderHash: renderHashBox.value, promptHash, label, payer: pay.payer, creator: licence.creator,
      selfAgentId: agent.selfAgentId, erc8004AgentId, renderer: image.renderer,
      ...(image.costUsdMicros !== undefined ? { renderCostUsd: (image.costUsdMicros / 1e6).toFixed(4) } : {}),
      media: kind,
      contentLabel: kind === "motion-preview" ? PREVIEW_LABEL : VIDEO_LABEL,
      ...(video ? {
        mime: "video/mp4", firstFrameHash: keccak256(image.bytes), videoModel: video.model, seconds: video.seconds,
        ...(video.costUsdMicros !== undefined ? { videoCostUsd: (video.costUsdMicros / 1e6).toFixed(4) } : {}),
      } : {}),
    };
    if (preview) await store.del(`preview:${parsed.previewId}`);
    await store.log("renders", json(receipt)).catch(() => {});
    // for the verify page: the off-chain half of the receipt (label, renderer, payment tx)
    await store.set(`receipt:${renderHashBox.value.toLowerCase()}`, json(receipt)).catch(() => {});
    // x402: the transaction that settled the payment (facilitator for exact; registry settle for escrow)
    c.header("PAYMENT-RESPONSE", encodePaymentResponseHeader({ success: true, transaction: paymentTx ?? txHash, network, payer: pay.payer }));
    return c.json(json({
      image: { mime: image.mime, base64: Buffer.from(image.bytes).toString("base64") },
      ...(video ? { video: { mime: "video/mp4", url: await deps.video!.store.url(licenceId, renderHashBox.value), label: receipt.contentLabel, bytes: video.bytes.length } } : {}),
      receipt,
    }));
  });

  // local video store: private short-lived links (R2 serves its own presigned URLs)
  app.get("/image/:token", async (c) => {
    const s = deps.video?.images;
    if (!(s instanceof LocalVideoStore)) return c.json({ error: "not_found" }, 404);
    const bytes = await s.resolve(c.req.param("token"));
    if (!bytes) return c.json({ error: "not_found", reason: "link expired, forged, or the licence was revoked" }, 404);
    return c.body(Buffer.from(bytes), 200, {
      "content-type": sniffMime(bytes), "cache-control": "no-store", "content-length": String(bytes.length),
      "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    });
  });

  app.get("/video/:token", async (c) => {
    const vs = deps.video?.store;
    if (!(vs instanceof LocalVideoStore)) return c.json({ error: "not_found" }, 404);
    const bytes = await vs.resolve(c.req.param("token"));
    if (!bytes) return c.json({ error: "not_found", reason: "link expired, forged, or the licence was revoked" }, 404);
    return c.body(Buffer.from(bytes), 200, { "content-type": "video/mp4", "cache-control": "no-store", "content-length": String(bytes.length) });
  });

  function exactRequirements(licence: LicenceView, amount: bigint): PaymentRequirements | undefined {
    if (!eq(licence.token, net.token.address)) return undefined; // the facilitator settles only the network token
    return {
      scheme: "exact", network, asset: net.token.address, amount: amount.toString(),
      payTo: chain.serviceAddress, maxTimeoutSeconds: 300, extra: { name: net.token.eip712.name, version: net.token.eip712.version },
    };
  }

  async function paymentRequired(
    c: Context,
    a: {
      licenceId: bigint; formatBit: number; promptHash: Hex; licence: LicenceView; agent: VerifiedAgent; erc8004AgentId?: bigint; agentWallet?: Address; exactReq?: PaymentRequirements;
      amount: bigint; media: Media; previewId?: string; fallback?: Record<string, unknown>;
    },
  ) {
    const accepts: PaymentRequirements[] = [];
    if (a.exactReq) accepts.push(a.exactReq);
    if (a.erc8004AgentId !== undefined && a.agentWallet) {
      const expiresAt = Math.floor(now() / 1000) + config.escrowQuoteTtlSeconds;
      const jobId = keccak256(encodeAbiParameters(
        [{ type: "string" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes32" }, { type: "bytes32" }],
        [ESCROW_SCHEME, BigInt(net.chainId), config.registry, a.agent.selfAgentId, a.erc8004AgentId, a.licenceId, a.formatBit, a.amount, BigInt(expiresAt), a.promptHash, toHex(randomBytes(32))],
      ));
      const quote: EscrowQuote = {
        jobId, selfAgentId: a.agent.selfAgentId.toString(), erc8004AgentId: a.erc8004AgentId.toString(), agentWallet: a.agentWallet,
        licenceId: a.licenceId.toString(), format: a.formatBit, amount: a.amount.toString(), token: a.licence.token, promptHash: a.promptHash, expiresAt,
        media: a.media, ...(a.previewId ? { previewId: a.previewId } : {}),
      };
      // kept past expiry so a late payment is answered with quote_expired (and refund advice), not unknown_job
      await store.set(`quote:${jobId}`, quote, config.escrowQuoteTtlSeconds + REFUND_DELAY_SECONDS + 86400);
      accepts.push({
        scheme: ESCROW_SCHEME, network, asset: a.licence.token, amount: quote.amount, payTo: config.registry, maxTimeoutSeconds: config.escrowQuoteTtlSeconds,
        extra: {
          registry: config.registry, jobId, licenceId: quote.licenceId, format: a.formatBit, expiresAt, selfAgentId: quote.selfAgentId,
          erc8004AgentId: quote.erc8004AgentId, payFrom: a.agentWallet, media: a.media, ...(a.previewId ? { previewId: a.previewId } : {}),
          calls: [`${a.licence.token}.approve(${config.registry}, ${quote.amount})`, `${config.registry}.pay(${quote.licenceId}, ${jobId}, ${quote.amount}, ${a.formatBit})`],
          retry: `same request, fresh Self signature, PAYMENT-SIGNATURE = base64(JSON {x402Version:2, accepted, payload:{jobId, txHash}})`,
        },
      });
    }
    if (a.exactReq) a.exactReq.extra = { ...a.exactReq.extra, media: a.media, ...(a.previewId ? { previewId: a.previewId } : {}) };
    const what = a.previewId ? "motion preview (not AI video)" : a.media === "video" ? "video render" : "render";
    const body: PaymentRequired & { fallback?: Record<string, unknown> } = {
      x402Version: 2,
      error: a.fallback ? `the video model refused; a motion preview is offered at the image price` : accepts.length ? "payment required" : "no payment option: send your ERC-8004 agent id or use the network token",
      resource: { url: `${config.publicUrl}/render`, description: `Faceprint ${what}, licence #${a.licenceId}`, mimeType: "application/json" },
      accepts,
      extensions: { "builder-code": declareBuilderCodeExtension(config.attributionCode) },
      ...(a.fallback ? { fallback: { ...a.fallback, previewId: a.previewId } } : {}),
    };
    c.header("PAYMENT-REQUIRED", encodePaymentRequiredHeader(body));
    return c.json(body, 402);
  }

  return app;
}

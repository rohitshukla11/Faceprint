/**
 * POST /render {licenceId, format, prompt}
 *
 *   1. Self check            → 403 unverified_agent
 *   2. per-human quota       → 429 quota_exceeded
 *   3. licence terms         → 404 not_found | 403 revoked | expired | out_of_terms
 *   4. x402 v2, two schemes  → 402 with PAYMENT-REQUIRED
 *        exact             (Celo facilitator) → service pays the creator via settleDirect
 *        faceprint-escrow  (agent pays FaceprintRegistry.pay from its Altana wallet) → settle
 *   5. render (mock unless RENDER_REAL=1)
 *   6. receipt: renderHash = keccak256(image), promptHash = keccak256(prompt), label
 *
 * Every refusal is logged (store stream "refusals") for the demo.
 */
import { Hono, type Context } from "hono";
import {
  FORMAT, NETWORKS, REFUND_DELAY_SECONDS, loadDoNotList, promptHashOf, promptViolations, type Format,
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
  brand?: Omit<BrandDeps, "app" | "config" | "store" | "auth" | "selfFetch" | "media">;
  /** dashboard origins allowed by CORS (default http://localhost:3000) */
  webOrigins?: string[];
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
}

interface RenderRequest { licenceId: bigint; format: Format; prompt: string }

function parseBody(raw: string): RenderRequest | string {
  let b: { licenceId?: unknown; format?: unknown; prompt?: unknown };
  try { b = JSON.parse(raw); } catch { return "body must be JSON"; }
  if (typeof b.licenceId !== "number" && typeof b.licenceId !== "string") return "licenceId required";
  if (!/^[0-9]+$/.test(String(b.licenceId))) return "licenceId must be a positive integer";
  if (typeof b.format !== "string" || !(b.format in FORMAT)) return `format must be one of ${Object.keys(FORMAT).join(", ")}`;
  if (typeof b.prompt !== "string" || b.prompt.trim().length === 0 || b.prompt.length > 1000) return "prompt must be 1-1000 characters";
  return { licenceId: BigInt(String(b.licenceId)), format: b.format as Format, prompt: b.prompt };
}

const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

export function createApp(deps: Deps) {
  const { config, chain, verifier, renderer, store, facilitator } = deps;
  const now = deps.now ?? (() => Date.now());
  const net = NETWORKS[config.chain];
  const network = `eip155:${net.chainId}` as const;
  const app = new Hono();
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
    mountBrand({ ...deps.brand, app, config, store, auth: deps.auth, media: deps.media, selfFetch: (url, init) => Promise.resolve(app.fetch(new Request(url, init))) });

  app.get("/health", (c) => c.json({ ok: true, chain: config.chain, registry: config.registry, service: chain.serviceAddress, renderer: renderer.name }));

  /** How other agents call this service. */
  app.get("/.well-known/faceprint.json", (c) =>
    c.json({
      name: "faceprint-service",
      endpoint: `${config.publicUrl}/render`,
      method: "POST",
      body: { licenceId: "uint", format: Object.keys(FORMAT), prompt: "string (<=1000)" },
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
    const { licenceId, format, prompt } = parsed;
    const formatBit = FORMAT[format];
    const promptHash = promptHashOf(prompt);
    const ctx: Record<string, unknown> = { licenceId, format };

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
    let violations;
    try {
      violations = promptViolations(prompt, await loadDoNotList(licence.doNotListURI, licence.doNotListHash, deps.fetchImpl));
    } catch (e) {
      return refuse(c, 403, { error: "out_of_terms", reason: "do_not_list_unverifiable" }, { ...ctx, detail: (e as Error).message });
    }
    if (violations.length) return refuse(c, 403, { error: "out_of_terms", reason: "do_not_list", matched: violations }, ctx);

    // 4. payment
    const exactReq = exactRequirements(licence);
    const sig = headers["payment-signature"];
    if (!sig) return paymentRequired(c, { licenceId, formatBit, promptHash, licence, agent, erc8004AgentId, agentWallet, exactReq });

    let payload: PaymentPayload;
    try { payload = decodePaymentSignatureHeader(sig); } catch { return refuse(c, 400, { error: "bad_request", reason: "PAYMENT-SIGNATURE is not valid x402 v2" }, ctx); }

    const renderHashBox: { value?: Hex } = {};
    let pay: { scheme: string; payer: Address; amount: bigint; settleTx: () => Promise<Hash>; cleanup?: () => Promise<void>; facilitatorSettle?: () => Promise<SettleResponse> };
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
        settleTx: () => chain.settleDirect(licenceId, payer, BigInt(exactReq.amount), renderHashBox.value!, promptHash, formatBit),
      };
    } else if (payload.accepted?.scheme === ESCROW_SCHEME) {
      const p = payload.payload as { jobId?: Hex; txHash?: Hash };
      if (!p?.jobId || !p?.txHash) return refuse(c, 400, { error: "bad_request", reason: "escrow payload needs jobId and txHash" }, ctx);
      const quote = await store.get<EscrowQuote>(`quote:${p.jobId}`);
      if (!quote) return refuse(c, 402, { error: "escrow_invalid", reason: "unknown_job" }, { ...ctx, jobId: p.jobId });
      if (quote.selfAgentId !== agent.selfAgentId.toString()) return refuse(c, 403, { error: "escrow_invalid", reason: "job_bound_to_another_agent" }, { ...ctx, jobId: p.jobId });
      if (quote.licenceId !== licenceId.toString() || quote.format !== formatBit || quote.promptHash !== promptHash)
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
      };
    } else {
      return refuse(c, 402, { error: "payment_invalid", reason: `unsupported scheme ${payload.accepted?.scheme}` }, ctx);
    }

    // 5. render
    let image;
    try {
      const references = deps.media ? await deps.media.references(licenceId) : [];
      image = await renderer.render({ licenceId, format, prompt, references });
    } catch (e) {
      await pay.cleanup?.();
      if (e instanceof RenderCapError) return refuse(c, 429, { error: "render_capacity", reason: e.message }, ctx);
      return refuse(c, 502, { error: "render_failed", reason: (e as Error).message.slice(0, 200) }, ctx);
    }
    renderHashBox.value = keccak256(image.bytes);

    // 6. settle on-chain, then answer
    let paymentTx: string | undefined;
    if (pay.facilitatorSettle) {
      const s = await pay.facilitatorSettle().catch((e: Error) => ({ success: false, errorReason: e.message }) as SettleResponse);
      if (!s.success) return refuse(c, 502, { error: "settlement_failed", reason: s.errorReason ?? "facilitator settle failed" }, ctx);
      paymentTx = s.transaction;
    }
    let txHash: Hash;
    try {
      txHash = await pay.settleTx();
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
    };
    await store.log("renders", json(receipt)).catch(() => {});
    // for the verify page: the off-chain half of the receipt (label, renderer, payment tx)
    await store.set(`receipt:${renderHashBox.value.toLowerCase()}`, json(receipt)).catch(() => {});
    // x402: the transaction that settled the payment (facilitator for exact; registry settle for escrow)
    c.header("PAYMENT-RESPONSE", encodePaymentResponseHeader({ success: true, transaction: paymentTx ?? txHash, network, payer: pay.payer }));
    return c.json(json({ image: { mime: image.mime, base64: Buffer.from(image.bytes).toString("base64") }, receipt }));
  });

  function exactRequirements(licence: LicenceView): PaymentRequirements | undefined {
    if (!eq(licence.token, net.token.address)) return undefined; // the facilitator settles only the network token
    return {
      scheme: "exact", network, asset: net.token.address, amount: licence.pricePerRender.toString(),
      payTo: chain.serviceAddress, maxTimeoutSeconds: 300, extra: { name: net.token.eip712.name, version: net.token.eip712.version },
    };
  }

  async function paymentRequired(
    c: Context,
    a: { licenceId: bigint; formatBit: number; promptHash: Hex; licence: LicenceView; agent: VerifiedAgent; erc8004AgentId?: bigint; agentWallet?: Address; exactReq?: PaymentRequirements },
  ) {
    const accepts: PaymentRequirements[] = [];
    if (a.exactReq) accepts.push(a.exactReq);
    if (a.erc8004AgentId !== undefined && a.agentWallet) {
      const expiresAt = Math.floor(now() / 1000) + config.escrowQuoteTtlSeconds;
      const jobId = keccak256(encodeAbiParameters(
        [{ type: "string" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes32" }, { type: "bytes32" }],
        [ESCROW_SCHEME, BigInt(net.chainId), config.registry, a.agent.selfAgentId, a.erc8004AgentId, a.licenceId, a.formatBit, a.licence.pricePerRender, BigInt(expiresAt), a.promptHash, toHex(randomBytes(32))],
      ));
      const quote: EscrowQuote = {
        jobId, selfAgentId: a.agent.selfAgentId.toString(), erc8004AgentId: a.erc8004AgentId.toString(), agentWallet: a.agentWallet,
        licenceId: a.licenceId.toString(), format: a.formatBit, amount: a.licence.pricePerRender.toString(), token: a.licence.token, promptHash: a.promptHash, expiresAt,
      };
      // kept past expiry so a late payment is answered with quote_expired (and refund advice), not unknown_job
      await store.set(`quote:${jobId}`, quote, config.escrowQuoteTtlSeconds + REFUND_DELAY_SECONDS + 86400);
      accepts.push({
        scheme: ESCROW_SCHEME, network, asset: a.licence.token, amount: quote.amount, payTo: config.registry, maxTimeoutSeconds: config.escrowQuoteTtlSeconds,
        extra: {
          registry: config.registry, jobId, licenceId: quote.licenceId, format: a.formatBit, expiresAt, selfAgentId: quote.selfAgentId,
          erc8004AgentId: quote.erc8004AgentId, payFrom: a.agentWallet,
          calls: [`${a.licence.token}.approve(${config.registry}, ${quote.amount})`, `${config.registry}.pay(${quote.licenceId}, ${jobId}, ${quote.amount}, ${a.formatBit})`],
          retry: `same request, fresh Self signature, PAYMENT-SIGNATURE = base64(JSON {x402Version:2, accepted, payload:{jobId, txHash}})`,
        },
      });
    }
    const body: PaymentRequired = {
      x402Version: 2,
      error: accepts.length ? "payment required" : "no payment option: send your ERC-8004 agent id or use the network token",
      resource: { url: `${config.publicUrl}/render`, description: `Faceprint render, licence #${a.licenceId}`, mimeType: "application/json" },
      accepts,
      extensions: { "builder-code": declareBuilderCodeExtension(config.attributionCode) },
    };
    c.header("PAYMENT-REQUIRED", encodePaymentRequiredHeader(body));
    return c.json(body, 402);
  }

  return app;
}

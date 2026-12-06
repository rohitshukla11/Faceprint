import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { encodeDoNotList, FORMAT, NETWORKS } from "@faceprint/chain";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { keccak256, type Address, type Hash, type Hex } from "viem";
import { createApp, ESCROW_SCHEME, type Facilitator } from "../src/app.js";
import type { JobPaidEvent, LicenceView, ServiceChain } from "../src/chain.js";
import type { ServiceConfig } from "../src/config.js";
import { MockRenderer, RenderCapError, type Renderer } from "../src/renderer.js";
import type { AgentCheck, AgentVerifier } from "../src/self.js";
import { FileStore } from "../src/store.js";
import { OMNI_PRICING, OmniVideo, VideoBudget } from "../src/video.js";
import { LocalVideoStore } from "../src/videoStore.js";
import { RefundQueue } from "../src/refunds.js";

const NET = NETWORKS.celoSepolia;
const REGISTRY = "0x912fdf9f84f4c7790f99bf124b5f18dc132e730a" as Address;
const SERVICE = "0x574BEd4ccc098E6dD2F66512CabEd80A5095020f" as Address;
const HUMAN = "0x68343Aa0598b7FCAA102769D172e59cdDfae10f2" as Address; // owns the brand agent
const CREATOR = "0x1111111111111111111111111111111111111111" as Address;
const ALTANA = "0xe17446C4bF00c53E961B1Cfbd3115f263282eecC" as Address;
const SELF_KEY = "0x7501701CC1F5C798d24660e38270CD11762395ef" as Address;
const TX = ("0x" + "ab".repeat(32)) as Hash;
const SETTLE_TX = ("0x" + "cd".repeat(32)) as Hash;
const REFUND_TX = ("0x" + "ef".repeat(32)) as Hash;
const DNL = encodeDoNotList({ categories: ["alcohol", "politics"], keywords: ["energy drink"] });

class FakeChain implements ServiceChain {
  serviceAddress = SERVICE;
  status = 0;
  licence: LicenceView = {
    creator: CREATOR, expiry: 9_999_999_999n, formats: 7, revoked: false, token: NET.token.address, renderCap: 10, renderCount: 0, reserved: 0,
    pricePerRender: 20_000n, doNotListHash: DNL.hash, doNotListURI: DNL.uri,
  };
  owners: Record<string, Address> = { "1231": HUMAN };
  wallets: Record<string, Address> = { "1231": ALTANA };
  paid?: Partial<JobPaidEvent>;
  state: "None" | "Paid" | "Settled" | "Refunded" = "Paid";
  settled: unknown[] = [];
  direct: unknown[] = [];
  async renderStatus() { return this.status; }
  async getLicence() { return this.licence; }
  async erc8004Owner(id: bigint) { return this.owners[id.toString()]; }
  async erc8004AgentWallet(id: bigint) { return this.wallets[id.toString()]; }
  async findJobPaid(_tx: Hash, jobId: Hex) {
    if (!this.paid) return undefined;
    return { jobId, licenceId: 1n, payer: ALTANA, amount: 20_000n, format: FORMAT["9:16"], blockTimestamp: BigInt(Math.floor(Date.now() / 1000)), ...this.paid } as JobPaidEvent;
  }
  async jobState() { return this.state; }
  async settle(...a: unknown[]) { this.settled.push(a); return SETTLE_TX; }
  async settleDirect(...a: unknown[]) { this.direct.push(a); return SETTLE_TX; }
  refunded: Hex[] = [];
  async refund(jobId: Hex) { this.refunded.push(jobId); return REFUND_TX; }
}

class FakeVerifier implements AgentVerifier {
  result: AgentCheck = { ok: true, agent: { selfAgentId: 47n, agentAddress: SELF_KEY, nullifier: 777n, human: HUMAN } };
  async verify() { return this.result; }
}

class FakeFacilitator implements Facilitator {
  valid = true;
  payer: Address = ALTANA;
  settleOk = true;
  settled = 0;
  async verify() { return { isValid: this.valid, payer: this.payer, invalidReason: this.valid ? undefined : "invalid_signature" }; }
  async settle() { this.settled++; return { success: this.settleOk, transaction: TX, network: `eip155:${NET.chainId}` as const, errorReason: this.settleOk ? undefined : "boom" }; }
}

let chain: FakeChain, verifier: FakeVerifier, facilitator: FakeFacilitator, store: FileStore, dir: string, renderer: Renderer;
const config: ServiceConfig = {
  chain: "celoSepolia", selfChain: "celo", port: 0, publicUrl: "http://test", basePath: "", videoEnabled: true, registry: REGISTRY, dataDir: "", quotaPerHumanPerDay: 3, escrowQuoteTtlSeconds: 600,
  facilitatorUrl: "http://facilitator", attributionCode: "celo_ec48d82b2245", renderReal: false, realMaxImagesPerDay: 20, realMaxUsdMicrosPerDay: 1_000_000,
};
const app = () => createApp({ config, chain, verifier, renderer, store, facilitator });
const body = (o: Record<string, unknown> = {}) => JSON.stringify({ licenceId: 1, format: "9:16", prompt: "9:16 ad: the creator running along a riverside path at sunrise, tagline Run your city", ...o });
const post = (b = body(), headers: Record<string, string> = { "x-faceprint-agent-id": "1231" }) =>
  app().request("/render", { method: "POST", body: b, headers: { "content-type": "application/json", ...headers } });
const refusals = () => readFileSync(join(dir, "refusals.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

async function quote(b = body()) {
  const res = await post(b);
  expect(res.status).toBe(402);
  const pr = decodePaymentRequiredHeader(res.headers.get("PAYMENT-REQUIRED")!) as PaymentRequired;
  return pr.accepts.find((a) => a.scheme === ESCROW_SCHEME)!;
}
const escrowHeader = (accepted: PaymentRequirements, jobId = accepted.extra.jobId as Hex) =>
  encodePaymentSignatureHeader({ x402Version: 2, accepted, payload: { jobId, txHash: TX } } as PaymentPayload);

beforeEach(() => {
  chain = new FakeChain();
  verifier = new FakeVerifier();
  facilitator = new FakeFacilitator();
  dir = mkdtempSync(join(tmpdir(), "faceprint-"));
  store = new FileStore(dir);
  renderer = new MockRenderer();
});

describe("POST /render refusals", () => {
  it("400 on a bad body", async () => {
    expect((await post(body({ format: "4:3" }))).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
  });

  it("403 unverified_agent when Self verification fails, and logs it", async () => {
    verifier.result = { ok: false, reason: "not_registered" };
    const res = await post(body(), {});
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "unverified_agent", reason: "not_registered" });
    expect(refusals()[0]).toMatchObject({ status: 403, error: "unverified_agent", reason: "not_registered" });
  });

  it("403 agent_identity_mismatch when the ERC-8004 agent belongs to someone else", async () => {
    chain.owners["1231"] = CREATOR;
    const res = await post();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("agent_identity_mismatch");
  });

  it("429 quota_exceeded per human, across all of that human's agents", async () => {
    await store.set(`quota:777:${new Date().toISOString().slice(0, 10)}`, 3);
    const res = await post();
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: "quota_exceeded", limit: 3 });
  });

  it.each([
    [1, 404, "not_found", undefined],
    [2, 403, "revoked", undefined],
    [3, 403, "expired", undefined],
    [4, 403, "out_of_terms", "render_cap_reached"],
    [5, 403, "out_of_terms", "format_not_allowed"],
  ])("renderStatus %i -> %i %s", async (status, code, error, reason) => {
    chain.status = status;
    const res = await post();
    expect(res.status).toBe(code);
    const j = await res.json();
    expect(j.error).toBe(error);
    if (reason) expect(j.reason).toBe(reason);
  });

  it("403 out_of_terms when the prompt hits the creator's do-not list", async () => {
    const res = await post(body({ prompt: "A cold beer at the bar" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "out_of_terms", reason: "do_not_list", matched: [{ category: "alcohol", term: "beer" }] });
    expect((await post(body({ prompt: "launch of a new Energy Drink" }))).status).toBe(403);
  });

  it("403 out_of_terms when the do-not list cannot be verified (fail closed)", async () => {
    chain.licence = { ...chain.licence, doNotListHash: ("0x" + "00".repeat(32)) as Hex };
    const res = await post();
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "out_of_terms", reason: "do_not_list_unverifiable" });
  });
});

describe("402 payment required", () => {
  it("offers exact and faceprint-escrow, with the builder code", async () => {
    const res = await post();
    expect(res.status).toBe(402);
    const pr = decodePaymentRequiredHeader(res.headers.get("PAYMENT-REQUIRED")!) as PaymentRequired;
    expect(pr.x402Version).toBe(2);
    expect(pr.accepts.map((a) => a.scheme)).toEqual(["exact", ESCROW_SCHEME]);
    const [exact, escrow] = pr.accepts;
    expect(exact).toMatchObject({ network: "eip155:11142220", asset: NET.token.address, amount: "20000", payTo: SERVICE, extra: { name: "USDC", version: "2" } });
    expect(escrow).toMatchObject({ payTo: REGISTRY, amount: "20000", extra: { registry: REGISTRY, licenceId: "1", format: 1, selfAgentId: "47", erc8004AgentId: "1231", payFrom: ALTANA } });
    expect(escrow.extra.expiresAt).toBeGreaterThan(Date.now() / 1000 + 590);
    expect((pr.extensions?.["builder-code"] as { info: { a: string } }).info.a).toBe("celo_ec48d82b2245");
  });

  it("offers only exact when the agent sends no ERC-8004 id (escrow needs a bound wallet)", async () => {
    const res = await post(body(), {});
    const pr = decodePaymentRequiredHeader(res.headers.get("PAYMENT-REQUIRED")!) as PaymentRequired;
    expect(pr.accepts.map((a) => a.scheme)).toEqual(["exact"]);
  });

  it("each quote has a fresh jobId", async () => {
    expect((await quote()).extra.jobId).not.toBe((await quote()).extra.jobId);
  });
});

describe("faceprint-escrow", () => {
  it("renders, settles, returns image + receipt, counts quota", async () => {
    const accepted = await quote();
    chain.paid = {};
    const res = await post(body(), { "x-faceprint-agent-id": "1231", "payment-signature": escrowHeader(accepted) });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.image.mime).toBe("image/svg+xml");
    expect(j.receipt).toMatchObject({ txHash: SETTLE_TX, scheme: ESCROW_SCHEME, licenceId: "1", amount: "20000", format: "9:16", label: "paid by brand", payer: ALTANA });
    expect(j.receipt.renderHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(chain.settled).toHaveLength(1);
    expect(res.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    expect(await store.get(`quota:777:${new Date().toISOString().slice(0, 10)}`)).toBe(1);
  });

  it("labels a render self-paid when the creator owns the paying agent", async () => {
    chain.licence = { ...chain.licence, creator: HUMAN };
    const accepted = await quote();
    chain.paid = {};
    const j = await (await post(body(), { "x-faceprint-agent-id": "1231", "payment-signature": escrowHeader(accepted) })).json();
    expect(j.receipt.label).toBe("self-paid");
  });

  const cases: [string, () => void, number, string][] = [
    ["no JobPaid event in the tx", () => { chain.paid = undefined; }, 402, "no_job_paid_event"],
    ["underpaid", () => { chain.paid = { amount: 1n }; }, 402, "underpaid"],
    ["paid by a wallet that is not the agent's ERC-8004 agentWallet", () => { chain.paid = { payer: CREATOR }; }, 403, "payer_not_agent_wallet"],
    ["paid after the quote expired", () => { chain.paid = { blockTimestamp: BigInt(Math.floor(Date.now() / 1000) + 3600) }; }, 402, "quote_expired"],
    ["job refunded or settled already", () => { chain.paid = {}; chain.state = "Refunded"; }, 409, "job_not_open"],
    ["event for another licence", () => { chain.paid = { licenceId: 2n }; }, 402, "event_differs_from_quote"],
  ];
  it.each(cases)("refuses: %s", async (_n, setup, code, reason) => {
    const accepted = await quote();
    setup();
    const res = await post(body(), { "x-faceprint-agent-id": "1231", "payment-signature": escrowHeader(accepted) });
    expect(res.status).toBe(code);
    expect(await res.json()).toMatchObject({ error: "escrow_invalid", reason });
    expect(chain.settled).toHaveLength(0);
  });

  it("refuses an unknown jobId", async () => {
    const accepted = await quote();
    const res = await post(body(), { "x-faceprint-agent-id": "1231", "payment-signature": escrowHeader(accepted, ("0x" + "11".repeat(32)) as Hex) });
    expect(await res.json()).toMatchObject({ error: "escrow_invalid", reason: "unknown_job" });
  });

  it("refuses a job quoted to another agent", async () => {
    const accepted = await quote();
    chain.paid = {};
    verifier.result = { ok: true, agent: { selfAgentId: 99n, agentAddress: SELF_KEY, nullifier: 777n, human: HUMAN } };
    const res = await post(body(), { "x-faceprint-agent-id": "1231", "payment-signature": escrowHeader(accepted) });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ reason: "job_bound_to_another_agent" });
  });

  it("refuses a retry whose prompt differs from the quote", async () => {
    const accepted = await quote();
    chain.paid = {};
    const res = await post(body({ prompt: "A different scene" }), { "x-faceprint-agent-id": "1231", "payment-signature": escrowHeader(accepted) });
    expect(await res.json()).toMatchObject({ reason: "request_differs_from_quote" });
  });

  it("refuses to use one job twice", async () => {
    const accepted = await quote();
    chain.paid = {};
    const h = { "x-faceprint-agent-id": "1231", "payment-signature": escrowHeader(accepted) };
    expect((await post(body(), h)).status).toBe(200);
    const res = await post(body(), h);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "job_already_used" });
    expect(chain.settled).toHaveLength(1);
  });

  it("429 render_capacity when the real renderer's daily cap is hit; the job stays usable", async () => {
    const accepted = await quote();
    chain.paid = {};
    renderer = { name: "capped", render: async () => { throw new RenderCapError("cap"); } };
    const h = { "x-faceprint-agent-id": "1231", "payment-signature": escrowHeader(accepted) };
    expect((await post(body(), h)).status).toBe(429);
    renderer = new MockRenderer();
    expect((await post(body(), h)).status).toBe(200);
  });
});

describe("exact (x402 facilitator)", () => {
  async function exactHeader() {
    const res = await post();
    const pr = decodePaymentRequiredHeader(res.headers.get("PAYMENT-REQUIRED")!) as PaymentRequired;
    const accepted = pr.accepts.find((a) => a.scheme === "exact")!;
    return encodePaymentSignatureHeader({ x402Version: 2, accepted, payload: { signature: "0x", authorization: {} } } as PaymentPayload);
  }

  it("verifies, renders, settles via the facilitator, then pays the creator with settleDirect", async () => {
    const h = await exactHeader();
    const res = await post(body(), { "x-faceprint-agent-id": "1231", "payment-signature": h });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.receipt).toMatchObject({ scheme: "exact", paymentTx: TX, txHash: SETTLE_TX, payer: ALTANA });
    expect(decodePaymentResponseHeader(res.headers.get("PAYMENT-RESPONSE")!).transaction).toBe(TX);
    expect(chain.direct).toHaveLength(1);
    // settleDirect waits for the facilitator's payment tx before pulling its funds
    expect(chain.direct[0]![6]).toBe(TX);
  });

  it("402 payment_invalid when the facilitator rejects the payment", async () => {
    const h = await exactHeader();
    facilitator.valid = false;
    const res = await post(body(), { "x-faceprint-agent-id": "1231", "payment-signature": h });
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ error: "payment_invalid", reason: "invalid_signature" });
  });

  it("403 payer_not_bound when someone else's wallet pays", async () => {
    const h = await exactHeader();
    facilitator.payer = CREATOR;
    const res = await post(body(), { "x-faceprint-agent-id": "1231", "payment-signature": h });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("payer_not_bound");
  });

  it("502 settlement_failed and no settleDirect when the facilitator cannot settle", async () => {
    const h = await exactHeader();
    facilitator.settleOk = false;
    const res = await post(body(), { "x-faceprint-agent-id": "1231", "payment-signature": h });
    expect(res.status).toBe(502);
    expect(chain.direct).toHaveLength(0);
  });

  it("402 when the accepted terms were altered", async () => {
    const res0 = await post();
    const pr = decodePaymentRequiredHeader(res0.headers.get("PAYMENT-REQUIRED")!) as PaymentRequired;
    const accepted = { ...pr.accepts[0], amount: "1" };
    const h = encodePaymentSignatureHeader({ x402Version: 2, accepted, payload: {} } as PaymentPayload);
    const res = await post(body(), { "x-faceprint-agent-id": "1231", "payment-signature": h });
    expect(res.status).toBe(402);
  });
});

// ------------------------------------------------------------------ video (Gemini Omni Flash, mocked)
describe("video renders (Omni mocked)", () => {
  const VDNL = encodeDoNotList({ categories: ["alcohol", "claims", "politics"], keywords: [], video: { allowed: true, multiplier: 3 } });
  // a minimal MP4 header ("ftyp" box) followed by payload bytes
  const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, ...Array.from({ length: 64 }, (_, i) => i)]);
  const RUN = "9:16 ad: the creator running along a riverside path at sunrise, motion, bright morning light, tagline 'Run your city'";
  let omniCalls: { url: string; body: any }[];
  let omniReply: (signal: AbortSignal) => Promise<Response>;
  let vstore: LocalVideoStore, istore: LocalVideoStore, refunds: RefundQueue, budget: VideoBudget, now: number;

  const omniFetch = (async (url: string, init?: RequestInit) => {
    omniCalls.push({ url, body: JSON.parse(String(init?.body)) });
    return omniReply(init!.signal!);
  }) as typeof fetch;
  const okReply = () => Promise.resolve(new Response(JSON.stringify({
    id: "int-1", status: "completed",
    steps: [{ type: "user_input" }, { type: "model_output", content: [{ type: "video", mime_type: "video/mp4", data: Buffer.from(MP4).toString("base64") }] }],
    usage: { total_output_tokens: 23168 },
  }), { status: 200 }));

  const vapp = (timeoutMs = 2000) => createApp({
    config, chain, verifier, renderer, store, facilitator,
    video: { generator: new OmniVideo("test-key", "gemini-omni-1.2-flash", OMNI_PRICING, omniFetch, timeoutMs), budget, store: vstore, refunds, images: istore },
  });
  const vbody = (o: Record<string, unknown> = {}) => JSON.stringify({ licenceId: 1, format: "9:16", prompt: RUN, media: "video", ...o });
  const vpost = (b = vbody(), headers: Record<string, string> = {}, timeoutMs?: number) =>
    vapp(timeoutMs).request("/render", { method: "POST", body: b, headers: { "content-type": "application/json", "x-faceprint-agent-id": "1231", ...headers } });
  const offers = async (res: Response) => (decodePaymentRequiredHeader(res.headers.get("PAYMENT-REQUIRED")!) as PaymentRequired).accepts;

  beforeEach(() => {
    chain.licence = { ...chain.licence, doNotListHash: VDNL.hash, doNotListURI: VDNL.uri };
    omniCalls = [];
    omniReply = okReply;
    now = Date.now();
    vstore = new LocalVideoStore(join(dir, "videos"), "secret", store, "http://test");
    istore = new LocalVideoStore(join(dir, "images"), "secret", store, "http://test", "images");
    refunds = new RefundQueue(store, chain, () => now);
    budget = new VideoBudget(store);
  });

  it("VIDEO_ENABLED=0 refuses video even when the licence allows it (public deployment: images only)", async () => {
    const off = createApp({ config: { ...config, videoEnabled: false }, chain, verifier, renderer, store, facilitator, video: { generator: new OmniVideo("test-key", "gemini-omni-1.2-flash", OMNI_PRICING, omniFetch), budget, store: vstore, refunds, images: istore } });
    const res = await off.request("/render", { method: "POST", body: vbody(), headers: { "content-type": "application/json", "x-faceprint-agent-id": "1231" } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "out_of_terms", reason: "video_unavailable" });
    expect(omniCalls).toHaveLength(0);
  });

  it("quotes a video at price × the licence's multiplier, in both schemes", async () => {
    const res = await vpost();
    expect(res.status).toBe(402);
    const [exact, escrow] = await offers(res);
    expect(exact!.amount).toBe("60000");
    expect(escrow!.amount).toBe("60000");
    expect(escrow!.extra).toMatchObject({ media: "video", format: FORMAT["9:16"] });
  });

  it("403 video_not_allowed when the licence document has no video consent", async () => {
    chain.licence = { ...chain.licence, doNotListHash: DNL.hash, doNotListURI: DNL.uri };
    const res = await vpost();
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "out_of_terms", reason: "video_not_allowed" });
  });

  it("400 for a video that is not 9:16", async () => {
    expect((await vpost(vbody({ format: "1:1" }))).status).toBe(400);
  });

  it("success: image first, then the GENERATED image (never a reference photo) is Omni's first frame; MP4 hashed, stored, settled", async () => {
    const accepted = (await offers(await vpost()))[1]!;
    chain.paid = { amount: 60_000n };
    const res = await vpost(vbody(), { "payment-signature": escrowHeader(accepted) });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(omniCalls).toHaveLength(1);
    const sent = omniCalls[0]!.body;
    expect(sent.model).toBe("gemini-omni-1.2-flash");
    expect(sent.response_format).toMatchObject({ type: "video", duration: "4s", resolution: "720p", aspect_ratio: "9:16" });
    expect(sent.background).toBeUndefined(); // one synchronous call, no polling
    expect(sent.input[0].data).toBe(j.image.base64); // the rendered ad image
    expect(sent.input[1].text).toContain("exact first frame");
    expect(j.receipt).toMatchObject({
      media: "video", contentLabel: "AI-generated · licensed likeness", mime: "video/mp4", videoModel: "gemini-omni-1.2-flash",
      renderHash: keccak256(MP4), firstFrameHash: keccak256(Buffer.from(j.image.base64, "base64")), amount: "60000", videoCostUsd: "0.2780",
    });
    expect(chain.settled).toHaveLength(1);
    // the stored clip is byte-identical (Omni's C2PA / SynthID metadata untouched) and served by a private link
    const v = await vapp().request(new URL(j.video.url).pathname);
    expect(v.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await v.arrayBuffer())).toEqual(MP4);
    expect(await budget.spentToday()).toMatchObject({ videos: 1, videoUsdMicros: 278_016 });
  });

  it("image renders are kept for the receipts: private /image/ link, byte-identical, gone after revoke", async () => {
    const body = vbody({ media: "image" });
    const accepted = (await offers(await vpost(body)))[1]!;
    chain.paid = { amount: BigInt(accepted.amount) };
    const res = await vpost(body, { "payment-signature": escrowHeader(accepted) });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(await istore.list(1n)).toEqual([j.receipt.renderHash.toLowerCase()]);
    const url = await istore.url(1n, j.receipt.renderHash);
    expect(new URL(url).pathname).toMatch(/^\/image\//);
    const r = await vapp().request(new URL(url).pathname);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(new Uint8Array(Buffer.from(j.image.base64, "base64")));
    // a video link token is not an image link (separate keys)
    expect((await vapp().request(new URL(url).pathname.replace("/image/", "/video/"))).status).toBe(404);
    expect(await istore.purge(1n)).toBe(1);
    expect((await vapp().request(new URL(url).pathname)).status).toBe(404);
  });

  it("refusal: nothing settled, escrow job refunded, a motion preview offered at the image price; paying it delivers a labelled MP4", async () => {
    omniReply = () => Promise.resolve(new Response(JSON.stringify({ error: { status: "INVALID_ARGUMENT", message: "Blocked by safety filters: photorealistic real person" } }), { status: 400 }));
    const accepted = (await offers(await vpost()))[1]!;
    chain.paid = { amount: 60_000n };
    const res = await vpost(vbody(), { "payment-signature": escrowHeader(accepted) });
    expect(res.status).toBe(402);
    const j = await res.json();
    expect(j.fallback).toMatchObject({ kind: "motion-preview", label: "Motion preview, not AI video", video: { charged: false } });
    expect(chain.settled).toHaveLength(0);
    expect((await refunds.pending()).map((r) => r.jobId)).toEqual([accepted.extra.jobId]);
    const [exact2, escrow2] = await offers(res);
    expect(exact2!.amount).toBe("20000");
    expect(escrow2!.amount).toBe("20000");
    expect(escrow2!.extra.previewId).toBe(j.fallback.previewId);

    chain.paid = { amount: 20_000n };
    const res2 = await vpost(vbody({ previewId: j.fallback.previewId }), { "payment-signature": escrowHeader(escrow2!) });
    expect(res2.status).toBe(200);
    const k = await res2.json();
    expect(omniCalls).toHaveLength(1); // the preview is not another model call
    expect(k.receipt).toMatchObject({ media: "motion-preview", contentLabel: "Motion preview, not AI video", amount: "20000" });
    const mp4 = new Uint8Array(await (await vapp().request(new URL(k.video.url).pathname)).arrayBuffer());
    expect(k.receipt.renderHash).toBe(keccak256(mp4));
    expect(chain.settled).toHaveLength(1);
    // one preview per refusal
    expect((await vpost(vbody({ previewId: j.fallback.previewId }))).status).toBe(404);
  }, 30_000);

  it("timeout: 502 video_failed, no settle, the escrow job is refunded by the service when the registry allows", async () => {
    omniReply = (signal) => new Promise((_r, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    const accepted = (await offers(await vpost()))[1]!;
    chain.paid = { amount: 60_000n };
    const res = await vpost(vbody(), { "payment-signature": escrowHeader(accepted) }, 50);
    expect(res.status).toBe(502);
    const j = await res.json();
    expect(j).toMatchObject({ error: "video_failed", charged: false, refund: { jobId: accepted.extra.jobId } });
    expect(j.reason).toContain("did not answer");
    expect(chain.settled).toHaveLength(0);
    expect(await refunds.sweep()).toEqual([]); // not yet: REFUND_DELAY
    now += 31 * 60 * 1000;
    expect(await refunds.sweep()).toEqual([{ jobId: accepted.extra.jobId, tx: REFUND_TX }]);
    expect(chain.refunded).toEqual([accepted.extra.jobId]);
    expect(await refunds.pending()).toEqual([]);
  });

  it("exact scheme: an Omni failure never settles the authorization (nothing moves)", async () => {
    omniReply = () => Promise.resolve(new Response("upstream error", { status: 500 }));
    const res0 = await vpost();
    const accepted = (await offers(res0))[0]!;
    const h = encodePaymentSignatureHeader({ x402Version: 2, accepted, payload: { signature: "0x", authorization: {} } } as PaymentPayload);
    const res = await vpost(vbody(), { "payment-signature": h });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: "video_failed", charged: false });
    expect(facilitator.settled).toBe(0);
    expect(chain.direct).toHaveLength(0);
  });

  it("caps: at 8 videos today, 429 video_capacity before any 402; total spend counts images too", async () => {
    const day = new Date().toISOString().slice(0, 10);
    await store.set(`video:count:${day}`, 8);
    let res = await vpost();
    expect(res.status).toBe(429);
    expect((await res.json()).reason).toContain("8 per UTC day");
    await store.set(`video:count:${day}`, 0);
    await store.set(`real:usdMicros:${day}`, 2_900_000);
    res = await vpost();
    expect(res.status).toBe(429);
    expect((await res.json()).reason).toContain("$3 per UTC day");
    expect(omniCalls).toHaveLength(0);
  });

  it("revoke deletes the licence's videos and kills their links", async () => {
    const h = keccak256(MP4);
    await vstore.put(1n, h, MP4);
    const url = await vstore.url(1n, h);
    expect((await vapp().request(new URL(url).pathname)).status).toBe(200);
    expect(await vstore.purge(1n)).toBe(1);
    expect((await vapp().request(new URL(url).pathname)).status).toBe(404);
    expect(await vstore.list(1n)).toEqual([]);
  });
});

describe("BASE_PATH (one origin: the website forwards /api/* unchanged)", () => {
  const based = { ...config, basePath: "/api", publicUrl: "https://faceprint.example/api" };
  it("serves every route under the prefix; the Self signature covers the full path; the x402 resource includes it", async () => {
    const seen: string[] = [];
    const v = new (class extends FakeVerifier { async verify(r: { url: string }) { seen.push(r.url); return this.result; } })();
    const a = createApp({ config: based, chain, verifier: v, renderer, store, facilitator });
    expect((await a.request("/api/health")).status).toBe(200);
    expect((await a.request("/health")).status).toBe(404);
    expect((await a.request("/render", { method: "POST", body: body(), headers: { "content-type": "application/json" } })).status).toBe(404);
    const res = await a.request("/api/render?x=1", { method: "POST", body: body(), headers: { "content-type": "application/json", "x-faceprint-agent-id": "1231" } });
    expect(res.status).toBe(402);
    expect(seen).toEqual(["/api/render?x=1"]);
    const pr = decodePaymentRequiredHeader(res.headers.get("PAYMENT-REQUIRED")!) as PaymentRequired;
    expect(pr.resource.url).toBe("https://faceprint.example/api/render");
    expect((await (await a.request("/api/.well-known/faceprint.json")).json()).endpoint).toBe("https://faceprint.example/api/render");
  });
});

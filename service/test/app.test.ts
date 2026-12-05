import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { encodeDoNotList, FORMAT, NETWORKS } from "@faceprint/chain";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import type { Address, Hash, Hex } from "viem";
import { createApp, ESCROW_SCHEME, type Facilitator } from "../src/app.js";
import type { JobPaidEvent, LicenceView, ServiceChain } from "../src/chain.js";
import type { ServiceConfig } from "../src/config.js";
import { MockRenderer, RenderCapError, type Renderer } from "../src/renderer.js";
import type { AgentCheck, AgentVerifier } from "../src/self.js";
import { FileStore } from "../src/store.js";

const NET = NETWORKS.celoSepolia;
const REGISTRY = "0x912fdf9f84f4c7790f99bf124b5f18dc132e730a" as Address;
const SERVICE = "0x574BEd4ccc098E6dD2F66512CabEd80A5095020f" as Address;
const HUMAN = "0x68343Aa0598b7FCAA102769D172e59cdDfae10f2" as Address; // owns the cafe agent
const CREATOR = "0x1111111111111111111111111111111111111111" as Address;
const ALTANA = "0xe17446C4bF00c53E961B1Cfbd3115f263282eecC" as Address;
const SELF_KEY = "0x7501701CC1F5C798d24660e38270CD11762395ef" as Address;
const TX = ("0x" + "ab".repeat(32)) as Hash;
const SETTLE_TX = ("0x" + "cd".repeat(32)) as Hash;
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
}

class FakeVerifier implements AgentVerifier {
  result: AgentCheck = { ok: true, agent: { selfAgentId: 47n, agentAddress: SELF_KEY, nullifier: 777n, human: HUMAN } };
  async verify() { return this.result; }
}

class FakeFacilitator implements Facilitator {
  valid = true;
  payer: Address = ALTANA;
  settleOk = true;
  async verify() { return { isValid: this.valid, payer: this.payer, invalidReason: this.valid ? undefined : "invalid_signature" }; }
  async settle() { return { success: this.settleOk, transaction: TX, network: `eip155:${NET.chainId}` as const, errorReason: this.settleOk ? undefined : "boom" }; }
}

let chain: FakeChain, verifier: FakeVerifier, facilitator: FakeFacilitator, store: FileStore, dir: string, renderer: Renderer;
const config: ServiceConfig = {
  chain: "celoSepolia", selfChain: "celo", port: 0, publicUrl: "http://test", registry: REGISTRY, dataDir: "", quotaPerHumanPerDay: 3, escrowQuoteTtlSeconds: 600,
  facilitatorUrl: "http://facilitator", attributionCode: "celo_ec48d82b2245", renderReal: false, realMaxImagesPerDay: 20, realMaxUsdMicrosPerDay: 1_000_000,
};
const app = () => createApp({ config, chain, verifier, renderer, store, facilitator });
const body = (o: Record<string, unknown> = {}) => JSON.stringify({ licenceId: 1, format: "9:16", prompt: "Sunny cafe, person smiling with a flat white", ...o });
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

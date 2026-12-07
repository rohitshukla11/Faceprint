import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { NETWORKS } from "@faceprint/chain";
import { faceprintSessionPermissions } from "@faceprint/chain/altana";
import { privateKeyToAccount } from "viem/accounts";
import { keccak256, type Address, type Hex } from "viem";
import { LocalVideoStore } from "../src/videoStore.js";
import { createApp, type Facilitator } from "../src/app.js";
import { Auth } from "../src/auth.js";
import { AgentStore, checkGrantedPermissions, MANAGED_NOTICE } from "../src/brand.js";
import type { ServiceChain } from "../src/chain.js";
import type { ServiceConfig } from "../src/config.js";
import { KeyBox } from "../src/keybox.js";
import type { Ledger, ReceiptRow } from "../src/ledger.js";
import { MockRenderer } from "../src/renderer.js";
import type { AgentVerifier } from "../src/self.js";
import { FileStore } from "../src/store.js";
import { adoptBrandAgentKey } from "../src/seed.js";

const NET = NETWORKS.celoSepolia;
const REGISTRY = "0x912fdf9f84f4c7790f99bf124b5f18dc132e730a" as Address;
const owner = privateKeyToAccount(("0x" + "31".repeat(32)) as Hex);
const other = privateKeyToAccount(("0x" + "32".repeat(32)) as Hex);
const creator = "0x84278A4a70e93E2a3A37E91239eC7e425664779B" as Address;
const WALLET = "0xe17446C4bF00c53E961B1Cfbd3115f263282eecC" as Address;
const config: ServiceConfig = {
  chain: "celoSepolia", selfChain: "celo", port: 0, publicUrl: "http://test", basePath: "", videoEnabled: true, registry: REGISTRY, dataDir: "",
  quotaPerHumanPerDay: 10, escrowQuoteTtlSeconds: 600, facilitatorUrl: "x", attributionCode: "celo_x", renderReal: false, realMaxImagesPerDay: 20, realMaxUsdMicrosPerDay: 1_000_000,
};
const chain = { serviceAddress: "0x574BEd4ccc098E6dD2F66512CabEd80A5095020f", renderStatus: async () => 0 } as unknown as ServiceChain;
// the real Self verifier refuses a request with no Self signature; this stand-in does the same
const verifier: AgentVerifier = { verify: async ({ headers }) => (headers["x-self-agent-signature"] ? { ok: false, reason: "test" } : { ok: false, reason: "missing Self Agent ID signature" }) };

const receipt = (o: Partial<ReceiptRow>): ReceiptRow => ({
  receiptId: "1", licenceId: "4", payer: WALLET, amount: "10000", format: "9:16", renderHash: `0x${"aa".repeat(32)}`, promptHash: `0x${"bb".repeat(32)}`,
  jobId: `0x${"cc".repeat(32)}`, selfPaid: false, txHash: `0x${"dd".repeat(32)}`, blockNumber: "1", creator, scheme: "escrow", ...o,
});
let keysOnAccount: Set<string>;
let allRows: ReceiptRow[] | undefined;
const SELF_KEY_269 = "0x8d6D833d838875629b8668Afbc4116cC046Be602" as Address;
const ledger: Ledger = {
  licencesOf: async () => [],
  receiptsByPayers: async () => [receipt({}), receipt({ receiptId: "2", creator: owner.address, licenceId: "2" })],
  allReceipts: async () => allRows ?? [receipt({}), receipt({ receiptId: "2", creator: owner.address, licenceId: "2" })],
  lookup: async (q) => (q === `0x${"aa".repeat(32)}` ? { receipt: receipt({}), tagged: true, explorer: "x" } : undefined),
  selfStatus: async (a) => (a.toLowerCase() === SELF_KEY_269.toLowerCase() ? { verified: true, selfAgentId: "269", owner: owner.address } : { verified: true, selfAgentId: "300" }),
  erc8004: async (id) => (id === 7n ? { owner: owner.address, wallet: WALLET } : { owner: other.address }),
  sessionSpendToday: async () => ({ limit: "30000", spent: "10000" }),
  selfSiblings: async () => [{ agentId: "269", owner: owner.address }, { agentId: "284", owner: owner.address }, { agentId: "999", owner: other.address }],
  balances: async () => ({ celo: "3980000000000000000", token: "60000" }),
  txTime: async () => ({ ok: true, at: "2026-12-06T19:11:31.000Z" }),
};

let store: FileStore, dir: string, auth: Auth, agents: AgentStore;
const app = () => createApp({
  config, chain, verifier, renderer: new MockRenderer(), store, facilitator: {} as Facilitator, auth,
  video: { images: new LocalVideoStore(join(dir, "images"), "secret", store, "http://test", "images") } as never,
  brand: { agents, ledger, pub: {} as never, hasKey: async (_w, pk) => keysOnAccount.has(pk.toLowerCase()), retryDelayMs: 1,
    altanaRecord: { wallet: WALLET, capPerDay: "0.05", expiry: "2026-12-07T19:07:02Z", grantTx: `0x${"0d".repeat(32)}`, revokeTx: `0x${"6f".repeat(32)}` } },
});
async function token(signer = owner) {
  const ch = await (await app().request(`/auth/challenge?address=${signer.address}`)).json();
  const signature = await signer.signMessage({ message: ch.message });
  const r = await app().request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: signer.address, issuedAt: ch.issuedAt, nonce: ch.nonce, signature }) });
  return (await r.json()).token as string;
}
const call = async (path: string, init: RequestInit = {}, signer = owner) =>
  app().request(path, { ...init, headers: { "content-type": "application/json", authorization: `Bearer ${await token(signer)}`, ...(init.headers ?? {}) } });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fp-brand-"));
  store = new FileStore(join(dir, "state"));
  auth = new Auth(Buffer.alloc(32, 9), NET.chainId);
  agents = new AgentStore(store, new KeyBox("cd".repeat(32)));
  keysOnAccount = new Set();
});

describe("managed agents", () => {
  it("creates an agent whose private keys never leave the service and are sealed at rest", async () => {
    const r = await (await call("/brand/agents", { method: "POST", body: JSON.stringify({ name: "running club" }) })).json();
    expect(r.agent.sessionPublicKey).toMatch(/^0x04[0-9a-f]{128}$/);
    expect(r.agent.sealed).toBeUndefined();
    const stored = (await agents.get(r.agent.id))!;
    const selfKey = agents.selfKey(stored);
    expect(privateKeyToAccount(selfKey).address).toBe(r.agent.selfAddress);
    expect(readFileSync(join(dir, "state", "state.json"), "utf8")).not.toContain(selfKey.slice(2));
    const list = await (await call("/brand/agents")).json();
    expect(list.agents).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(selfKey.slice(2));
    expect(list.managedNotice).toBe(MANAGED_NOTICE);
    expect(MANAGED_NOTICE).toMatch(/keys sit on the service/);
    expect(MANAGED_NOTICE).toMatch(/revoke/);
  });

  it("another account cannot touch the agent; no login, no list", async () => {
    const { agent } = await (await call("/brand/agents", { method: "POST", body: "{}" })).json();
    expect((await call(`/brand/agents/${agent.id}/self`, { method: "POST" }, other)).status).toBe(403);
    expect((await app().request("/brand/agents")).status).toBe(401);
  });

  it("Self registration: a linked handoff for the owner as human and the agent's key", async () => {
    const { agent } = await (await call("/brand/agents", { method: "POST", body: "{}" })).json();
    const r = await (await call(`/brand/agents/${agent.id}/self`, { method: "POST" })).json();
    const payload = JSON.parse(Buffer.from(new URL(r.url).searchParams.get("payload")!, "base64url").toString());
    expect(r.url.startsWith("https://agent-api.self.xyz/cli/register?payload=")).toBe(true);
    expect(payload).toMatchObject({ version: 1, operation: "register", mode: "linked", chainId: 42220, humanIdentifier: owner.address, endpointType: "celo" });
    expect(payload.userDefinedData.startsWith("K")).toBe(true);
    expect(payload.userDefinedData.toLowerCase()).toContain(agent.selfAddress.slice(2).toLowerCase());
    const s = await (await call(`/brand/agents/${agent.id}/self`)).json();
    expect(s).toEqual({ verified: true, selfAgentId: "300" });
  });

  it("links only an ERC-8004 identity the owner holds", async () => {
    const { agent } = await (await call("/brand/agents", { method: "POST", body: "{}" })).json();
    expect((await call(`/brand/agents/${agent.id}/erc8004`, { method: "POST", body: JSON.stringify({ agentId: 8 }) })).status).toBe(403);
    expect((await call(`/brand/agents/${agent.id}/erc8004`, { method: "POST", body: JSON.stringify({ agentId: 7 }) })).status).toBe(200);
  });
});

describe("Altana session", () => {
  const perms = faceprintSessionPermissions({ registry: REGISTRY, token: NET.token.address, capAtomic: 30000n, period: "day" });
  const permsJson = JSON.parse(JSON.stringify(perms, (_k, v) => (typeof v === "bigint" ? { $bigint: v.toString() } : v)));
  const grant = (id: string, publicKey: Hex, permissions: unknown = permsJson) =>
    call(`/brand/agents/${id}/session`, { method: "POST", body: JSON.stringify({ walletAddress: WALLET, publicKey, expiry: 9_999_999_999, permissions, capAtomic: "30000" }) });

  it("allowlist is fixed to USDC.approve + registry.pay", () => {
    expect(checkGrantedPermissions(perms, REGISTRY, NET.token.address)).toBeUndefined();
    expect(checkGrantedPermissions({ ...perms, calls: [...perms.calls, { to: NET.token.address, signature: "transfer(address,uint256)" }] }, REGISTRY, NET.token.address)).toMatch(/exactly/);
    expect(checkGrantedPermissions({ ...perms, calls: [perms.calls[0], { to: NET.token.address, signature: "transfer(address,uint256)" }] }, REGISTRY, NET.token.address)).toMatch(/exactly/);
  });

  it("records a grant only for the agent's own key, with the fixed allowlist, once it is on the account", async () => {
    const { agent } = await (await call("/brand/agents", { method: "POST", body: "{}" })).json();
    expect((await grant(agent.id, `0x04${"11".repeat(64)}`)).status).toBe(400);
    expect((await grant(agent.id, agent.sessionPublicKey, { calls: [], spend: [] })).status).toBe(400);
    expect((await grant(agent.id, agent.sessionPublicKey)).status).toBe(409); // not on the account
    keysOnAccount.add(agent.sessionPublicKey.toLowerCase());
    expect((await grant(agent.id, agent.sessionPublicKey)).status).toBe(200);
    const list = await (await call("/brand/agents")).json();
    expect(list.agents[0].status).toMatchObject({ sessionLive: true, budget: { limit: "30000", spent: "10000" } });
  });

  it("forgets a session only after the owner revoked it on-chain", async () => {
    const { agent } = await (await call("/brand/agents", { method: "POST", body: "{}" })).json();
    keysOnAccount.add(agent.sessionPublicKey.toLowerCase());
    await grant(agent.id, agent.sessionPublicKey);
    expect((await call(`/brand/agents/${agent.id}/session`, { method: "DELETE" })).status).toBe(409);
    keysOnAccount.clear();
    expect((await call(`/brand/agents/${agent.id}/session?tx=0x01`, { method: "DELETE" })).status).toBe(200);
    expect((await agents.get(agent.id))!.session).toBeUndefined();
  });

  it("a render without a session is not attempted", async () => {
    const { agent } = await (await call("/brand/agents", { method: "POST", body: "{}" })).json();
    const text = await (await call(`/brand/agents/${agent.id}/render`, { method: "POST", body: JSON.stringify({ licenceId: 4, format: "9:16", prompt: "running club ad" }) })).text();
    expect(text).toContain("event: done");
    expect(text).toContain("grant this agent an Altana session first");
  });

  it("an adopted agent (payFrom self-key) renders without a session, paying x402 exact from its own key", async () => {
    const a = await agents.create(owner.address, "brand agent", "celo", undefined, { erc8004AgentId: "7", payFrom: "self-key" });
    const text = await (await call(`/brand/agents/${a.id}/render`, { method: "POST", body: JSON.stringify({ licenceId: 4, format: "9:16", prompt: "running club ad" }) })).text();
    expect(text).not.toContain("grant this agent an Altana session first");
    expect(text).toContain("event: step");
    expect(text).toContain("unverified_agent"); // reached the service's Self check (the test verifier refuses every signature)
    expect(text).not.toContain("sealed");
  });

  it("adoptBrandAgentKey: seals the key once, checks the Self owner on-chain, and is idempotent", async () => {
    const root = new URL(`file://${dir}/`);
    mkdirSync(join(dir, "deployments"), { recursive: true });
    writeFileSync(join(dir, "deployments", "sepolia.json"), JSON.stringify({ agents: { "brand-agent": { owner: owner.address, erc8004AgentId: "7", selfAgentId: "269" } } }));
    const key = ("0x" + "41".repeat(32)) as Hex;
    const addr = privateKeyToAccount(key).address;
    const selfOwner = async (x: Address) => (x === addr ? { owner: owner.address, selfAgentId: "269" } : {});
    const a = await adoptBrandAgentKey({ root, chain: "celoSepolia", selfChain: "celo", store, agents, key, selfOwner });
    expect(a).toMatchObject({ owner: owner.address, selfAddress: addr, erc8004AgentId: "7", selfAgentId: "269", payFrom: "self-key" });
    expect(agents.selfKey(a)).toBe(key);
    expect(JSON.stringify(await store.get(`agent:${a.id}`))).not.toContain(key.slice(2));
    const again = await adoptBrandAgentKey({ root, chain: "celoSepolia", selfChain: "celo", store, agents, key, selfOwner });
    expect(again.id).toBe(a.id);
    expect(await agents.list(owner.address)).toHaveLength(1);
    await expect(adoptBrandAgentKey({ root, chain: "celoSepolia", selfChain: "celo", store, agents, key: ("0x" + "42".repeat(32)) as Hex, selfOwner }))
      .rejects.toThrow("not a Self agent of the brand agent's owner");
  });
});

describe("receipts, verify, anon", () => {
  it("labels receipts: own licence = self-paid, someone else's = paid by brand", async () => {
    // paid by the agentWallet of ERC-8004 agent #7, which this account owns
    await store.set(`receipt:0x${"aa".repeat(32)}`, { erc8004AgentId: "7" });
    const r = await (await call("/brand/receipts")).json();
    expect(r.receipts.map((x: { label: string }) => x.label)).toEqual(["paid by brand", "self-paid"]);
  });

  it("links the account's own agents by public on-chain identity only: Self Agent ID owner, ERC-8004 owner + agentWallet", async () => {
    const h = (b: string) => `0x${b.repeat(32)}` as Hex;
    allRows = [
      receipt({ receiptId: "4", payer: WALLET, renderHash: h("04") }), // names ERC-8004 #8: someone else's agent
      receipt({ receiptId: "3", payer: SELF_KEY_269, renderHash: h("03"), creator: owner.address }), // Self #269, NFT held by the account
      receipt({ receiptId: "2", payer: WALLET, renderHash: h("02"), creator: owner.address }), // agentWallet of #7, owned by the account
      receipt({ receiptId: "1", payer: "0x00000000000000000000000000000000000000b2", renderHash: h("01") }), // a stranger
    ];
    try {
      await store.set(`receipt:${h("02")}`, { erc8004AgentId: "7" });
      await store.set(`receipt:${h("04")}`, { erc8004AgentId: "8" });
      const r = await (await call("/brand/receipts")).json();
      expect(r.receipts.map((x: { receiptId: string; label: string }) => [x.receiptId, x.label])).toEqual([["3", "self-paid"], ["2", "self-paid"]]);
      expect((await (await call("/brand/receipts", {}, other)).json()).receipts).toEqual([]);
    } finally { allRows = undefined; }
  });

  it("linked status: ERC-8004 agent + agentWallet balances, the human's Self agents, the last Altana session (read-only)", async () => {
    const h = (b: string) => `0x${b.repeat(32)}` as Hex;
    allRows = [
      receipt({ receiptId: "3", payer: SELF_KEY_269, renderHash: h("03"), creator: owner.address }),
      receipt({ receiptId: "2", payer: WALLET, renderHash: h("02"), creator: owner.address }),
    ];
    try {
      await store.set(`receipt:${h("02")}`, { erc8004AgentId: "7" });
      const r = await (await call("/brand/linked")).json();
      expect(r.erc8004).toEqual([{ agentId: "7", wallet: WALLET, balances: { celo: "3980000000000000000", token: "60000" } }]);
      expect(r.self.map((s: { agentId: string }) => s.agentId)).toEqual(["269", "284"]); // 999 belongs to someone else
      expect(r.session).toMatchObject({ wallet: WALLET, capPerDay: "0.05", revokedAt: "2026-12-06T19:11:31.000Z" });
      const o = await (await call("/brand/linked", {}, other)).json();
      expect(o).toMatchObject({ erc8004: [], self: [] });
      expect(o.session).toBeUndefined();
    } finally { allRows = undefined; }
  });

  it("restores a receipt image only for the licence's creator and only if keccak256(bytes) is the on-chain renderHash", async () => {
    const bytes = new TextEncoder().encode("rendered image bytes");
    const rh = keccak256(bytes);
    const saved = ledger.lookup;
    ledger.lookup = async (q) => (q.toLowerCase() === rh ? { receipt: receipt({ receiptId: "1", licenceId: "1", renderHash: rh, creator: owner.address }), tagged: true, explorer: "x" } : undefined);
    try {
      const post = (body: unknown, signer = owner) => call("/brand/receipt-image", { method: "POST", body: JSON.stringify(body) }, signer);
      const b64 = Buffer.from(bytes).toString("base64");
      expect((await post({ renderHash: rh, base64: Buffer.from("other bytes").toString("base64") })).status).toBe(409);
      expect((await post({ renderHash: rh, base64: b64 }, other)).status).toBe(403);
      expect((await post({ renderHash: `0x${"ee".repeat(32)}`, base64: b64 })).status).toBe(404);
      const ok = await post({ renderHash: rh, base64: b64 });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ ok: true, receiptId: "1", bytes: bytes.length });
    } finally { ledger.lookup = saved; }
  });

  it("verify finds a receipt by renderHash with the service's label", async () => {
    await store.set(`receipt:0x${"aa".repeat(32)}`, { label: "paid by brand", renderer: "mock", scheme: "faceprint-escrow" });
    const r = await (await app().request(`/verify/0x${"aa".repeat(32)}`)).json();
    expect(r).toMatchObject({ found: true, tagged: true, service: { label: "paid by brand" } });
    expect((await app().request(`/verify/0x${"ab".repeat(32)}`)).status).toBe(404);
    expect((await app().request("/verify/nothex")).status).toBe(400);
  });

  it("anonymous bot is refused before any 402 is issued", async () => {
    const r = await (await app().request("/anon/render", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ licenceId: 4, format: "9:16", prompt: "running club ad" }) })).json();
    expect(r.status).toBe(403);
    expect(r.paymentRequiredIssued).toBe(false);
    expect(r.body.error).toBe("unverified_agent");
    expect(r.steps.at(-1)).toMatchObject({ step: "self", state: "fail" });
  });
});

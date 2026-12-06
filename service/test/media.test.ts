import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { consentMessage, encodeDoNotList, mediaHash, NETWORKS } from "@faceprint/chain";
import { privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";
import { createApp, type Facilitator } from "../src/app.js";
import { Auth } from "../src/auth.js";
import type { LicenceView, ServiceChain } from "../src/chain.js";
import type { ServiceConfig } from "../src/config.js";
import { MediaVault } from "../src/media.js";
import { licenceTerms, watchRevocations } from "../src/mediaRoutes.js";
import { MockRenderer } from "../src/renderer.js";
import type { AgentVerifier } from "../src/self.js";
import { FileStore } from "../src/store.js";

const NET = NETWORKS.celoSepolia;
const creator = privateKeyToAccount(("0x" + "11".repeat(32)) as Hex);
const stranger = privateKeyToAccount(("0x" + "22".repeat(32)) as Hex);
const KEY = "ab".repeat(32);
const DNL = encodeDoNotList({ categories: ["alcohol"], keywords: [] });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]);

const licence = (o: Partial<LicenceView> = {}): LicenceView => ({
  creator: creator.address, expiry: 9_999_999_999n, formats: 7, revoked: false, token: NET.token.address, renderCap: 10, renderCount: 0, reserved: 0,
  pricePerRender: 20_000n, doNotListHash: DNL.hash, doNotListURI: DNL.uri, ...o,
});
const config: ServiceConfig = {
  chain: "celoSepolia", selfChain: "celo", port: 0, publicUrl: "http://test", basePath: "", videoEnabled: true, registry: "0x912fdf9f84f4c7790f99bf124b5f18dc132e730a", dataDir: "",
  quotaPerHumanPerDay: 10, escrowQuoteTtlSeconds: 600, facilitatorUrl: "x", attributionCode: "celo_x", renderReal: false, realMaxImagesPerDay: 20, realMaxUsdMicrosPerDay: 1_000_000,
};

let store: FileStore, vault: MediaVault, dir: string, lic: LicenceView, status: number, auth: Auth;
const chain = {
  serviceAddress: "0x574BEd4ccc098E6dD2F66512CabEd80A5095020f" as Address,
  renderStatus: async () => status,
  getLicence: async () => lic,
} as unknown as ServiceChain;
const verifier: AgentVerifier = { verify: async () => ({ ok: true, agent: { selfAgentId: 1n, agentAddress: creator.address, nullifier: 5n, human: creator.address } }) };
const app = () => createApp({ config, chain, verifier, renderer: new MockRenderer(), store, facilitator: {} as Facilitator, media: vault, auth, revokeRetries: 0 });

async function upload(signer = creator, images = [PNG], ts = Math.floor(Date.now() / 1000)) {
  const { terms } = await licenceTerms(chain, config, 7n);
  const message = consentMessage({ licenceId: 7n, terms, imageHashes: images.map(mediaHash), timestamp: ts, chainId: NET.chainId });
  const signature = await signer.signMessage({ message });
  return app().request("/media/7", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ images: images.map((b) => ({ mime: "image/png", base64: Buffer.from(b).toString("base64") })), timestamp: ts, signature }) });
}
async function tokenFor(signer: typeof creator) {
  const ch = await (await app().request(`/auth/challenge?address=${signer.address}`)).json();
  const signature = await signer.signMessage({ message: ch.message });
  const r = await app().request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: signer.address, issuedAt: ch.issuedAt, nonce: ch.nonce, signature }) });
  return (await r.json()).token as string;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fp-media-"));
  store = new FileStore(join(dir, "state"));
  vault = new MediaVault(join(dir, "media"), KEY, store);
  auth = new Auth(Buffer.alloc(32, 7), NET.chainId);
  lic = licence();
  status = 0;
});

describe("media vault", () => {
  it("encrypts at rest: the file on disk is not the image", async () => {
    const item = await vault.put(7n, PNG, "image/png");
    const raw = readFileSync(join(dir, "media", "7", `${item.id}.enc`));
    expect(raw.includes(Buffer.from(PNG))).toBe(false);
    expect((await vault.get(7n, item.id))!.bytes).toEqual(PNG);
  });

  it("refuses other media types, oversize files and more than 5 per licence", async () => {
    await expect(vault.put(7n, PNG, "image/gif")).rejects.toThrow(/unsupported/);
    await expect(vault.put(7n, new Uint8Array(5 * 1024 * 1024 + 1), "image/png")).rejects.toThrow(/5 MB/);
    for (let i = 0; i < 5; i++) await vault.put(7n, PNG, "image/png");
    await expect(vault.put(7n, PNG, "image/png")).rejects.toThrow(/at most 5/);
  });

  it("purge deletes the files and kills every link already handed out", async () => {
    const item = await vault.put(7n, PNG, "image/png");
    const link = await vault.link(7n, item.id);
    expect(await vault.resolveLink(link)).toBeTruthy();
    expect(await vault.purge(7n, "revoked")).toEqual({ deleted: 1, totalDeleted: 1 });
    expect(await vault.purge(7n, "again")).toEqual({ deleted: 0, totalDeleted: 1 });
    expect(existsSync(join(dir, "media", "7"))).toBe(false);
    expect(await vault.resolveLink(link)).toBeUndefined();
    expect(await vault.list(7n)).toEqual([]);
    expect(readFileSync(join(dir, "state", "purges.jsonl"), "utf8")).toContain(item.sha256);
  });

  it("rejects a tampered or expired link", async () => {
    const item = await vault.put(7n, PNG, "image/png");
    const link = await vault.link(7n, item.id, -1);
    expect(await vault.resolveLink(link)).toBeUndefined();
    const good = await vault.link(7n, item.id);
    expect(await vault.resolveLink(good.slice(0, -2) + "xx")).toBeUndefined();
  });
});

describe("consent upload", () => {
  it("stores photos only with the creator's signature over the plain-English terms", async () => {
    const res = await upload();
    expect(res.status).toBe(200);
    expect((await vault.list(7n)).length).toBe(1);
    expect(readFileSync(join(dir, "state", "consents.jsonl"), "utf8")).toContain("I license my likeness");
  });

  it("refuses a signature from anyone but the creator", async () => {
    expect((await upload(stranger)).status).toBe(403);
    expect(await vault.list(7n)).toEqual([]);
  });

  it("refuses stale consent and revoked licences", async () => {
    expect((await upload(creator, [PNG], Math.floor(Date.now() / 1000) - 3600)).status).toBe(400);
    lic = licence({ revoked: true });
    expect((await upload()).status).toBe(403);
  });

  it("terms are plain English with price, cap, formats, do-not list and the revoke promise", async () => {
    const { terms } = await licenceTerms(chain, config, 7n);
    expect(terms).toMatch(/0\.02 USDC per render/);
    expect(terms).toMatch(/At most 10 renders/);
    expect(terms).toMatch(/9:16, 1:1, 16:9/);
    expect(terms).toMatch(/Never for: alcohol/);
    expect(terms).toMatch(/reference photos are deleted/);
  });
});

describe("previews and revoke", () => {
  it("only the creator can list; links are private and die on revoke", async () => {
    await upload();
    expect((await app().request("/media/7", { headers: { authorization: `Bearer ${await tokenFor(stranger)}` } })).status).toBe(403);
    const list = await (await app().request("/media/7", { headers: { authorization: `Bearer ${await tokenFor(creator)}` } })).json();
    const file = await app().request(list.items[0].link);
    expect(file.status).toBe(200);
    expect(file.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG);

    // not revoked on-chain yet: purge refused
    expect((await app().request("/media/7/revoked", { method: "POST" })).status).toBe(409);
    lic = licence({ revoked: true });
    expect(await (await app().request("/media/7/revoked", { method: "POST" })).json()).toMatchObject({ purged: true, deleted: 1 });
    expect((await app().request(list.items[0].link)).status).toBe(404);
  });

  it("a render refused as revoked also deletes the photos", async () => {
    await upload();
    status = 2;
    const res = await app().request("/render", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ licenceId: 7, format: "9:16", prompt: "running club ad" }) });
    expect(res.status).toBe(403);
    expect(await vault.list(7n)).toEqual([]);
  });

  it("the revocation watcher purges licences revoked on-chain", async () => {
    await upload();
    lic = licence({ revoked: true });
    const w = watchRevocations({ chain, media: vault, intervalMs: 1e9, log: () => {} });
    await w.tick();
    w.stop();
    expect(await vault.list(7n)).toEqual([]);
    expect(readdirSync(join(dir, "media"))).toEqual([]);
  });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { presignS3 } from "../src/videoStore.js";
import { isMp4, motionPreview } from "../src/video.js";
import { encodeDoNotList, loadDoNotList, parseDoNotList, promptViolations, videoPrice, videoTermsOf } from "@faceprint/chain";
import { payerLabel } from "../src/label.js";
import { GeminiRenderer, MockRenderer, RenderCapError } from "../src/renderer.js";
import { SelfVerifier, checkResult } from "../src/self.js";
import { FileStore } from "../src/store.js";

const ok = { valid: true, agentId: 5n, agentAddress: "0x1", nullifier: 9n, credentials: { olderThan: 18n, ofac: [false, true, true] } } as never;

describe("Self checks on top of the SDK", () => {
  it("accepts an adult with clean name-based OFAC checks (Aadhaar-style ofac[0] false is fine)", () => {
    expect(checkResult(ok)).toEqual({ ok: true });
  });
  it.each([
    ["invalid signature", { valid: false, error: "bad sig" }, "bad sig"],
    ["not registered", { agentId: 0n }, "not_registered"],
    ["credentials unreadable (SDK fails open here)", { credentials: undefined }, "credentials_unreadable"],
    ["under 18", { credentials: { olderThan: 0n, ofac: [true, true, true] } }, "under_18"],
    ["OFAC name+DOB failed", { credentials: { olderThan: 18n, ofac: [true, false, true] } }, "ofac_name_check_failed"],
    ["OFAC name+YOB failed", { credentials: { olderThan: 21n, ofac: [true, true, false] } }, "ofac_name_check_failed"],
    ["no human nullifier", { nullifier: 0n }, "no_human_nullifier"],
  ])("refuses: %s", (_n, patch, reason) => {
    expect(checkResult({ ...(ok as object), ...patch } as never)).toEqual({ ok: false, reason });
  });
});

describe("do-not list", () => {
  const dnl = encodeDoNotList({ categories: ["minors", "gambling"], keywords: ["Rival Coffee Co"] });
  it("round-trips through its data URI and hash", async () => {
    const list = await loadDoNotList(dnl.uri, dnl.hash);
    expect(list.categories).toEqual(["gambling", "minors"]);
    expect(list.keywords).toEqual(["rival coffee co"]);
  });
  it("matches whole words and phrases, case-insensitive", async () => {
    const list = await loadDoNotList(dnl.uri, dnl.hash);
    expect(promptViolations("Poker night at the CASINO", list).map((v) => v.term)).toEqual(["casino", "poker"]);
    expect(promptViolations("better coffee", list)).toEqual([]); // "bet" inside "better" is not a hit
    expect(promptViolations("unlike rival coffee co.", list)).toEqual([{ category: "keyword", term: "rival coffee co" }]);
  });
  it("fails on a hash mismatch", async () => {
    await expect(loadDoNotList(dnl.uri, ("0x" + "00".repeat(32)) as `0x${string}`)).rejects.toThrow(/mismatch/);
  });
});

describe("self-paid label (derived off-chain)", () => {
  const C = "0x00000000000000000000000000000000000000c1", P = "0x00000000000000000000000000000000000000b2";
  it("self-paid when the creator owns the paying agent or is the payer", () => {
    expect(payerLabel({ creator: C, payer: P, agentOwner: C })).toBe("self-paid");
    expect(payerLabel({ creator: C, payer: C })).toBe("self-paid");
    expect(payerLabel({ creator: C, payer: P, agentOwner: P })).toBe("paid by brand");
  });
});

describe("renderers", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("mock renderer is free and makes a new image each time (distinct renderHash, like a real model)", async () => {
    const r = new MockRenderer();
    const a = await r.render({ licenceId: 1n, format: "1:1", prompt: "x" });
    const b = await r.render({ licenceId: 1n, format: "1:1", prompt: "x" });
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(false);
    expect(new TextDecoder().decode(a.bytes)).toContain("SYNTHETIC");
  });

  const geminiOk = (usage = { promptTokenCount: 300, candidatesTokenCount: 1290 }) =>
    vi.fn(async (_u: string, _init?: RequestInit) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "AA==" } }] } }], usageMetadata: usage })));
  const quiet = () => {};

  it("real renderer refuses caps above 20 images or $1 a day", () => {
    const store = new FileStore(mkdtempSync(join(tmpdir(), "fp-")));
    expect(() => new GeminiRenderer("k", store, { maxImagesPerDay: 21, maxUsdMicrosPerDay: 1_000_000 })).toThrow();
    expect(() => new GeminiRenderer("k", store, { maxImagesPerDay: 20, maxUsdMicrosPerDay: 1_000_001 })).toThrow();
  });

  it("real renderer stops at the persisted daily image cap without calling the API", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fp-"));
    const fetchMock = geminiOk();
    vi.stubGlobal("fetch", fetchMock);
    const caps = { maxImagesPerDay: 2, maxUsdMicrosPerDay: 1_000_000 };
    const r = new GeminiRenderer("k", new FileStore(dir), caps, undefined, undefined, quiet);
    await r.render({ licenceId: 1n, format: "1:1", prompt: "x" });
    await r.render({ licenceId: 1n, format: "1:1", prompt: "x" });
    await expect(r.render({ licenceId: 1n, format: "1:1", prompt: "x" })).rejects.toBeInstanceOf(RenderCapError);
    // a restart reads the same counters
    await expect(new GeminiRenderer("k", new FileStore(dir), caps, undefined, undefined, quiet).render({ licenceId: 1n, format: "1:1", prompt: "x" })).rejects.toBeInstanceOf(RenderCapError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("measures cost per image from token usage and corrects the reservation", async () => {
    vi.stubGlobal("fetch", geminiOk({ promptTokenCount: 1000, candidatesTokenCount: 1290 }));
    const r = new GeminiRenderer("k", new FileStore(mkdtempSync(join(tmpdir(), "fp-"))), { maxImagesPerDay: 20, maxUsdMicrosPerDay: 1_000_000 }, undefined, undefined, quiet);
    const out = await r.render({ licenceId: 1n, format: "9:16", prompt: "x" });
    expect(out.costUsdMicros).toBe(300 + 38_700); // 1000 × $0.30/M + 1290 × $30/M
    expect(await r.spentToday()).toEqual({ images: 1, usdMicros: 39_000 });
  });

  it("stops at the dollar cap", async () => {
    vi.stubGlobal("fetch", geminiOk());
    const r = new GeminiRenderer("k", new FileStore(mkdtempSync(join(tmpdir(), "fp-"))), { maxImagesPerDay: 20, maxUsdMicrosPerDay: 100_000 }, undefined, undefined, quiet);
    await r.render({ licenceId: 1n, format: "1:1", prompt: "x" });
    // 39k spent; next reservation (60k) still fits under 100k, the one after does not
    await r.render({ licenceId: 1n, format: "1:1", prompt: "x" });
    await expect(r.render({ licenceId: 1n, format: "1:1", prompt: "x" })).rejects.toBeInstanceOf(RenderCapError);
  });

  it("sends the licence's reference photos and asks for a synthetic adult", async () => {
    const fetchMock = geminiOk();
    vi.stubGlobal("fetch", fetchMock);
    const r = new GeminiRenderer("k", new FileStore(mkdtempSync(join(tmpdir(), "fp-"))), { maxImagesPerDay: 20, maxUsdMicrosPerDay: 1_000_000 }, undefined, undefined, quiet);
    await r.render({ licenceId: 1n, format: "9:16", prompt: "running club ad", references: [{ bytes: new Uint8Array([1, 2, 3]), mime: "image/png" }] });
    const sent = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
    expect(sent.contents[0].parts[0].inlineData).toEqual({ mimeType: "image/png", data: "AQID" });
    expect(sent.contents[0].parts[1].text).toMatch(/synthetic, AI-generated adult/);
    expect(sent.generationConfig.imageConfig.aspectRatio).toBe("9:16");
  });
});

describe("config", async () => {
  const { loadConfig } = await import("../src/config.js");
  const base = { FACEPRINT_CHAIN: "celoSepolia", FACEPRINT_REGISTRY: "0x912fdf9f84f4c7790f99bf124b5f18dc132e730a", ATTRIBUTION_CODE: "celo_x" };
  it("verifies Self on Celo mainnet by default, whatever chain payments use", () => {
    expect(loadConfig(base)).toMatchObject({ chain: "celoSepolia", selfChain: "celo" });
    expect(loadConfig({ ...base, SELF_CHAIN: "celoSepolia" }).selfChain).toBe("celoSepolia");
    expect(() => loadConfig({ ...base, SELF_CHAIN: "base" })).toThrow();
  });
  it("BASE_PATH joins the public URL (Render's external URL when PUBLIC_URL is unset); VIDEO_ENABLED=0 turns video off", () => {
    expect(loadConfig(base)).toMatchObject({ basePath: "", publicUrl: "http://localhost:8402", videoEnabled: true });
    expect(loadConfig({ ...base, BASE_PATH: "/api", PORT: "8402", RENDER_EXTERNAL_URL: "https://faceprint.onrender.com" })).toMatchObject({ basePath: "/api", publicUrl: "https://faceprint.onrender.com/api" });
    expect(loadConfig({ ...base, BASE_PATH: "/api/", PUBLIC_URL: "https://x.test/api/" }).publicUrl).toBe("https://x.test/api");
    expect(loadConfig({ ...base, VIDEO_ENABLED: "0" }).videoEnabled).toBe(false);
    expect(() => loadConfig({ ...base, BASE_PATH: "api" })).toThrow();
  });
});

describe("licence data document: video terms", () => {
  it("a document without video keeps the exact v1 bytes (existing on-chain hashes still verify) and forbids video", () => {
    const a = encodeDoNotList({ categories: ["politics"], keywords: [] });
    expect(a.json).toBe('{"v":1,"categories":["politics"],"keywords":[]}');
    expect(videoTermsOf(parseDoNotList(a.json))).toEqual({ allowed: false, multiplier: 3 });
  });
  it("video terms are part of the hashed document; price × multiplier is exact", () => {
    const b = encodeDoNotList({ categories: ["alcohol", "claims", "politics"], keywords: [], video: { allowed: true, multiplier: 3 } });
    expect(parseDoNotList(b.json).video).toEqual({ allowed: true, multiplier: 3 });
    expect(b.hash).not.toBe(encodeDoNotList({ categories: ["alcohol", "claims", "politics"], keywords: [] }).hash);
    expect(videoPrice(20_000n, 3)).toBe(60_000n);
    expect(videoPrice(20_000n, 2.5)).toBe(50_000n);
    expect(() => encodeDoNotList({ categories: [], keywords: [], video: { allowed: true, multiplier: 0.5 } })).toThrow();
  });
  it("the demo list refuses medical and performance claims", () => {
    const d = parseDoNotList(encodeDoNotList({ categories: ["alcohol", "claims", "politics"], keywords: [] }).json);
    expect(promptViolations("Runner at sunrise, clinically proven to make you faster", d).map((h) => h.category)).toContain("claims");
    expect(promptViolations("9:16 ad: the creator running along a riverside path at sunrise, tagline 'Run your city'", d)).toEqual([]);
  });
});

describe("R2 presigned URLs", () => {
  it("SigV4 query presign, short-lived, never a public URL", () => {
    const u = new URL(presignS3({ accountId: "acc", bucket: "faceprint-videos", accessKeyId: "AKID", secretAccessKey: "secret" }, "GET", "videos/1/ab.mp4", 300, new Date("2026-12-06T12:00:00Z")));
    expect(u.host).toBe("acc.r2.cloudflarestorage.com");
    expect(u.pathname).toBe("/faceprint-videos/videos/1/ab.mp4");
    expect(u.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(u.searchParams.get("X-Amz-Credential")).toBe("AKID/20261206/auto/s3/aws4_request");
    expect(u.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("motion preview (ffmpeg-static)", () => {
  it("makes a 4 s MP4 from the licensed image", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const mp4 = await motionPreview({ image: new Uint8Array(png), mime: "image/png" });
    expect(isMp4(mp4)).toBe(true);
  }, 30_000);
});

describe("SelfVerifier (the real SDK verifier)", () => {
  it("refuses a request with no Self signature before any chain read", async () => {
    const client = { readContract: vi.fn(), call: vi.fn() } as never;
    const v = new SelfVerifier("celo", client);
    const r = await v.verify({ method: "POST", url: "/render", body: "{}", headers: {} });
    expect(r).toEqual({ ok: false, reason: "no_self_signature" });
    expect((client as { readContract: ReturnType<typeof vi.fn> }).readContract).not.toHaveBeenCalled();
  });

  it("refuses a request whose signature does not match the body", async () => {
    const v = new SelfVerifier("celo", { readContract: vi.fn() } as never);
    const r = await v.verify({ method: "POST", url: "/render", body: "{}", headers: { "x-self-agent-signature": "0x" + "11".repeat(65), "x-self-agent-timestamp": String(Date.now()), "x-self-agent-address": "0x0000000000000000000000000000000000000001" } });
    expect(r.ok).toBe(false);
  });
});

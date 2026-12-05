import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeDoNotList, loadDoNotList, promptViolations } from "@faceprint/chain";
import { payerLabel } from "../src/label.js";
import { GeminiRenderer, MockRenderer, RenderCapError } from "../src/renderer.js";
import { checkResult } from "../src/self.js";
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
  it("mock renderer is deterministic and free", async () => {
    const r = new MockRenderer();
    const a = await r.render({ licenceId: 1n, format: "1:1", prompt: "x" });
    const b = await r.render({ licenceId: 1n, format: "1:1", prompt: "x" });
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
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
    await r.render({ licenceId: 1n, format: "9:16", prompt: "cafe ad", references: [{ bytes: new Uint8Array([1, 2, 3]), mime: "image/png" }] });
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
});

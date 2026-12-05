/**
 * C. Real images on Celo Sepolia, synthetic faces only.
 *   1. a synthetic reference face (Gemini; no real person) — or --mock-face for a placeholder
 *   2. creator-test registers a licence and uploads the face behind a signed consent
 *      (plain-English terms; stored encrypted outside the repo)
 *   3. the cafe agent (Self #269) pays (x402 exact) and gets one 9:16 cafe ad
 *   4. creator-test revokes: renders refused, reference photo deleted, preview links dead
 * Prints the measured cost of every image.
 *
 * Service first (same DATA_DIR, so the persisted cap is shared):
 *   RENDER_REAL=1 GEMINI_API_KEY=… FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/service start
 * then:
 *   pnpm real:sepolia -- --send            # needs GEMINI_API_KEY here too, for the reference face
 *   pnpm real:sepolia -- --send --mock-face
 * Outputs (synthetic) go to ~/.faceprint/renders/, never the repo.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { parseEventLogs } from "viem";
import { render } from "../agent/src/cli.js";
import { consentMessage, encodeDoNotList, mediaHash } from "../packages/chain/src/index.js";
import { walletFromEnv } from "../packages/chain/src/chains.js";
import { NETWORKS } from "../packages/chain/src/networks.js";
import { faceprintRegistryAbi } from "../packages/chain/src/registry.js";
import { writeTagged } from "../packages/chain/src/tagged.js";
import { confirmTagged, loadEnv, readDeployments, txUrl } from "../packages/chain/scripts/lib.js";
import { GeminiRenderer } from "../service/src/renderer.js";
import { storeFromEnv } from "../service/src/store.js";

process.env.FACEPRINT_CHAIN = "celoSepolia";
const name = loadEnv();
const net = NETWORKS[name];
const d = readDeployments(name);
const registry = d.registry.address as `0x${string}`;
const argv = process.argv.slice(2);
const send = argv.includes("--send");
const mockFace = argv.includes("--mock-face");
const url = argv.find((a) => a.startsWith("--url="))?.slice(6) ?? "http://localhost:8402";
const outDir = join(homedir(), ".faceprint", "renders");
const ok = (b: boolean, m: string) => { console.log(`${b ? "PASS" : "FAIL"}  ${m}`); if (!b) process.exitCode = 1; };

/** A tiny synthetic placeholder PNG (flat colour with a lighter disc): no face at all. */
function placeholderPng(size = 96): Uint8Array {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const inDisc = (x - size / 2) ** 2 + (y - size * 0.4) ** 2 < (size * 0.22) ** 2;
      const o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = inDisc ? 0xd9 : 0x2a; raw[o + 1] = inDisc ? 0xe3 : 0x4a; raw[o + 2] = inDisc ? 0xea : 0x6f;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const t = Buffer.from(type); const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([l, t, data, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

const health = await fetch(new URL("/health", url)).then((r) => r.json()).catch(() => null);
console.log(JSON.stringify({ service: health ?? `not reachable at ${url}`, face: mockFace ? "mock placeholder" : "Gemini synthetic", outDir }));
if (!send) { console.log("Plan only. Re-run with --send."); process.exit(0); }
if (!health) throw new Error("start the service first");
if (!mockFace && !health.renderer?.startsWith("gemini")) throw new Error("service is not in RENDER_REAL mode");
mkdirSync(outDir, { recursive: true, mode: 0o700 });
const costs: { image: string; usd: string }[] = [];

// 1. synthetic reference face
let face: { bytes: Uint8Array; mime: string };
if (mockFace) face = { bytes: placeholderPng(), mime: "image/png" };
else {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY missing");
  const gem = new GeminiRenderer(key, storeFromEnv(process.env.DATA_DIR ?? "./service/data"), { maxImagesPerDay: 20, maxUsdMicrosPerDay: 1_000_000 }, process.env.GEMINI_IMAGE_MODEL);
  const ref = await gem.syntheticReference("a friendly adult barista in their thirties, warm smile");
  face = { bytes: ref.bytes, mime: ref.mime };
  costs.push({ image: "synthetic reference face", usd: (ref.costUsdMicros! / 1e6).toFixed(4) });
  writeFileSync(join(outDir, "synthetic-reference.png"), ref.bytes, { mode: 0o600 });
}

// 2. creator-test licenses it
const creator = walletFromEnv("CREATOR_TEST_PRIVATE_KEY", name);
const dnl = encodeDoNotList({ categories: ["alcohol", "gambling", "minors", "politics"], keywords: [] });
const reuse = argv.find((a) => a.startsWith("--licence="))?.slice(10); // reuse a creator-test licence from an interrupted run
let licenceId: bigint;
if (reuse) licenceId = BigInt(reuse);
else {
  const regTx = await writeTagged(creator, { address: registry, abi: faceprintRegistryAbi, functionName: "registerLicence",
    args: [net.token.address, 10_000n, 5, 1 /* 9:16 */, dnl.hash, dnl.uri, BigInt(Math.floor(Date.now() / 1000) + 2 * 86400)] });
  const { receipt } = await confirmTagged(name, regTx);
  licenceId = parseEventLogs({ abi: faceprintRegistryAbi, eventName: "LicenceRegistered", logs: receipt.logs })[0]!.args.licenceId;
}
console.log(`licence #${licenceId} by creator-test ${creator.account.address}`);
const { terms } = await (await fetch(new URL(`/licences/${licenceId}/terms`, url))).json();
console.log(`consent terms shown to the creator:\n  ${terms.split("\n").join("\n  ")}`);
const timestamp = Math.floor(Date.now() / 1000);
const signature = await creator.signMessage({ account: creator.account, message: consentMessage({ licenceId, terms, imageHashes: [mediaHash(face.bytes)], timestamp, chainId: net.chainId }) });
const up = await fetch(new URL(`/media/${licenceId}`, url), { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ images: [{ mime: face.mime, base64: Buffer.from(face.bytes).toString("base64") }], timestamp, signature }) });
ok(up.ok, `reference uploaded with signed consent: ${up.status} ${JSON.stringify(await up.json())}`);

// 3. the cafe agent orders one 9:16 cafe ad
const r = await render({ as: "cafe", pay: "exact", licence: licenceId.toString(), format: "9:16", url, quiet: true,
  prompt: "Vertical social ad for a neighbourhood cafe: the model holds a fresh flat white at the counter, morning light, warm tones, space for a headline at the top" });
const rc = r.body?.receipt;
ok(r.status === 200, `9:16 cafe ad: ${r.status} ${rc ? `renderer ${rc.renderer}, label "${rc.label}", cost $${rc.renderCostUsd ?? "0 (mock)"}, settle ${txUrl(name, rc.txHash)}` : JSON.stringify(r.body)}`);
if (r.body?.image) {
  const ext = r.body.image.mime === "image/svg+xml" ? "svg" : "png";
  writeFileSync(join(outDir, `cafe-ad-licence-${licenceId}.${ext}`), Buffer.from(r.body.image.base64, "base64"), { mode: 0o600 });
}
if (rc?.renderCostUsd) costs.push({ image: "9:16 cafe ad", usd: rc.renderCostUsd });

// 4. revoke: refused, photo deleted, links dead
const login = async () => {
  const ch = await (await fetch(new URL(`/auth/challenge?address=${creator.account.address}`, url))).json();
  const sig = await creator.signMessage({ account: creator.account, message: ch.message });
  return (await (await fetch(new URL("/auth/login", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: creator.account.address, issuedAt: ch.issuedAt, nonce: ch.nonce, signature: sig }) })).json()).token as string;
};
const token = await login();
const before = await (await fetch(new URL(`/media/${licenceId}`, url), { headers: { authorization: `Bearer ${token}` } })).json();
const link = before.items?.[0]?.link as string | undefined;
ok(!!link && (await fetch(new URL(link, url))).status === 200, `private preview link works before revoke (${before.items?.length ?? 0} photo)`);
const revTx = await writeTagged(creator, { address: registry, abi: faceprintRegistryAbi, functionName: "revoke", args: [licenceId] });
await confirmTagged(name, revTx);
const purge = await (await fetch(new URL(`/media/${licenceId}/revoked`, url), { method: "POST" })).json();
ok(purge.purged === true && purge.deleted === 1, `revoked (${txUrl(name, revTx)}): reference photo deleted ${JSON.stringify(purge)}`);
ok(!!link && (await fetch(new URL(link, url))).status === 404, "old preview link is dead (404)");
const after = await render({ as: "cafe", pay: "exact", licence: licenceId.toString(), format: "9:16", url, quiet: true, prompt: "another cafe ad" });
ok(after.status === 403 && after.body?.error === "revoked", `render after revoke refused: ${after.status} ${JSON.stringify(after.body)}`);

console.log("cost per image:", costs.length ? costs.map((c) => `${c.image} $${c.usd}`).join("; ") : "none (mock)");

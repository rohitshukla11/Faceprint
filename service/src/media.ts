/**
 * Reference media (a creator's synthetic reference photos), encrypted at rest.
 *
 * - Stored outside the repo: MEDIA_DIR (default ~/.faceprint/media/<chain>).
 * - Each file is AES-256-GCM encrypted with MEDIA_ENCRYPTION_KEY (32 bytes, hex,
 *   kept in a gitignored env file); plaintext never touches disk.
 * - There are no public URLs. Previews are short-lived HMAC links tied to a
 *   per-licence epoch; purge bumps the epoch so every link already handed out
 *   stops working at once.
 * - On revoke: purge deletes every file, the index and the consent record's
 *   media hashes, and logs what was deleted (likeness-near left revoked media
 *   public; this must not).
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Store } from "./store.js";

export type MediaItem = { id: string; mime: string; sha256: string; bytes: number; createdAt: string };
export const MEDIA_MIME = ["image/png", "image/jpeg", "image/webp"] as const;
export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
export const MAX_MEDIA_PER_LICENCE = 5;

export function defaultMediaDir(chain: string) {
  return join(homedir(), ".faceprint", "media", chain);
}

export class MediaVault {
  private readonly encKey: Buffer;
  private readonly linkKey: Buffer;
  constructor(private readonly dir: string, keyHex: string, private readonly store: Store) {
    const key = Buffer.from(keyHex.replace(/^0x/, ""), "hex");
    if (key.length !== 32) throw new Error("MEDIA_ENCRYPTION_KEY must be 32 bytes of hex");
    this.encKey = Buffer.from(hkdfSync("sha256", key, "faceprint-media", "enc", 32));
    this.linkKey = Buffer.from(hkdfSync("sha256", key, "faceprint-media", "link", 32));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  private readonly purgeHooks: ((licenceId: bigint) => Promise<unknown>)[] = [];
  /** Also delete these with a licence's reference photos (rendered videos). */
  onPurge(fn: (licenceId: bigint) => Promise<unknown>) { this.purgeHooks.push(fn); }

  private licenceDir(licenceId: bigint) {
    return join(this.dir, licenceId.toString());
  }

  async list(licenceId: bigint): Promise<MediaItem[]> {
    return (await this.store.get<MediaItem[]>(`media:${licenceId}`)) ?? [];
  }

  /** Licences that currently hold media (for the revocation watcher). */
  async licences(): Promise<string[]> {
    return (await this.store.get<string[]>("media:licences")) ?? [];
  }

  async put(licenceId: bigint, bytes: Uint8Array, mime: string): Promise<MediaItem> {
    if (!(MEDIA_MIME as readonly string[]).includes(mime)) throw new Error(`unsupported media type ${mime}`);
    if (bytes.length === 0 || bytes.length > MAX_MEDIA_BYTES) throw new Error("media must be 1 byte to 5 MB");
    const items = await this.list(licenceId);
    if (items.length >= MAX_MEDIA_PER_LICENCE) throw new Error(`at most ${MAX_MEDIA_PER_LICENCE} reference images per licence`);
    const id = randomBytes(12).toString("hex");
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.encKey, iv);
    c.setAAD(Buffer.from(`${licenceId}:${id}`));
    const ct = Buffer.concat([c.update(bytes), c.final()]);
    const d = this.licenceDir(licenceId);
    mkdirSync(d, { recursive: true, mode: 0o700 });
    writeFileSync(join(d, `${id}.enc`), Buffer.concat([iv, c.getAuthTag(), ct]), { mode: 0o600 });
    const item: MediaItem = { id, mime, sha256: "0x" + createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, createdAt: new Date().toISOString() };
    await this.store.set(`media:${licenceId}`, [...items, item]);
    const all = await this.licences();
    if (!all.includes(licenceId.toString())) await this.store.set("media:licences", [...all, licenceId.toString()]);
    return item;
  }

  async get(licenceId: bigint, id: string): Promise<{ bytes: Uint8Array; mime: string } | undefined> {
    const item = (await this.list(licenceId)).find((m) => m.id === id);
    const f = join(this.licenceDir(licenceId), `${id}.enc`);
    if (!item || !existsSync(f)) return undefined;
    const raw = readFileSync(f);
    const dec = createDecipheriv("aes-256-gcm", this.encKey, raw.subarray(0, 12));
    dec.setAAD(Buffer.from(`${licenceId}:${id}`));
    dec.setAuthTag(raw.subarray(12, 28));
    return { bytes: new Uint8Array(Buffer.concat([dec.update(raw.subarray(28)), dec.final()])), mime: item.mime };
  }

  async references(licenceId: bigint) {
    const out: { bytes: Uint8Array; mime: string }[] = [];
    for (const m of await this.list(licenceId)) {
      const r = await this.get(licenceId, m.id);
      if (r) out.push(r);
    }
    return out;
  }

  /** Delete every reference file for a licence and invalidate all preview links. Idempotent. */
  /** deleted: by this call; totalDeleted: by every purge of this licence (the watcher may have run first) */
  async purge(licenceId: bigint, reason: string): Promise<{ deleted: number; totalDeleted: number }> {
    const items = await this.list(licenceId);
    rmSync(this.licenceDir(licenceId), { recursive: true, force: true });
    await this.store.del(`media:${licenceId}`);
    await this.store.incrBy(`media:epoch:${licenceId}`, 1);
    await this.store.set("media:licences", (await this.licences()).filter((l) => l !== licenceId.toString()));
    if (items.length) await this.store.log("purges", { licenceId: licenceId.toString(), reason, deleted: items.map((i) => i.sha256), at: new Date().toISOString() });
    for (const h of this.purgeHooks) await h(licenceId);
    const totalDeleted = await this.store.incrBy(`media:purged:${licenceId}`, items.length);
    return { deleted: items.length, totalDeleted };
  }

  /** A private, short-lived preview link (not cacheable; dies on purge). */
  async link(licenceId: bigint, id: string, ttlSeconds = 300): Promise<string> {
    const epoch = (await this.store.get<number>(`media:epoch:${licenceId}`)) ?? 0;
    const body = Buffer.from(JSON.stringify({ l: licenceId.toString(), i: id, e: epoch, x: Math.floor(Date.now() / 1000) + ttlSeconds })).toString("base64url");
    return `${body}.${createHmac("sha256", this.linkKey).update(body).digest("base64url")}`;
  }

  async resolveLink(token: string): Promise<{ licenceId: bigint; id: string } | undefined> {
    const [body, mac] = token.split(".");
    if (!body || !mac) return undefined;
    const want = createHmac("sha256", this.linkKey).update(body).digest();
    const got = Buffer.from(mac, "base64url");
    if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined;
    const p = JSON.parse(Buffer.from(body, "base64url").toString()) as { l: string; i: string; e: number; x: number };
    if (p.x < Date.now() / 1000) return undefined;
    const epoch = (await this.store.get<number>(`media:epoch:${p.l}`)) ?? 0;
    if (p.e !== epoch) return undefined;
    return { licenceId: BigInt(p.l), id: p.i };
  }
}

export { consentMessage, consentTerms } from "@faceprint/chain";

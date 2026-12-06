/**
 * Where rendered videos live. Never in the KV store (Upstash is for small state). Two backends:
 *   - LocalVideoStore (default): a folder outside the repo (DATA_DIR/videos, mode 0700), served by
 *     GET /video/:token with a short-lived HMAC link that dies when the licence's videos are purged.
 *   - R2VideoStore (VIDEO_STORE=r2): a private Cloudflare R2 bucket (S3 API; free tier 10 GB-month,
 *     1M writes, 10M reads a month, no egress fee). Uploads, reads and deletes all use SigV4 presigned
 *     URLs; a read link lives 5 minutes. No public bucket URL is ever used.
 * Bytes are stored exactly as produced (no re-encoding). On revoke, purge(licenceId) deletes every
 * video of that licence (the media vault calls it with the reference photos).
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "./store.js";

export interface VideoStore {
  readonly kind: "local" | "r2";
  put(licenceId: bigint, renderHash: string, bytes: Uint8Array): Promise<void>;
  /** a private, short-lived URL for one video */
  url(licenceId: bigint, renderHash: string, ttlSeconds?: number): Promise<string>;
  /** delete every video of a licence; returns how many */
  purge(licenceId: bigint): Promise<number>;
  list(licenceId: bigint): Promise<string[]>;
}

const HASH = /^0x[0-9a-f]{64}$/;
const norm = (h: string) => {
  const x = h.toLowerCase();
  if (!HASH.test(x)) throw new Error("renderHash must be 32 bytes of hex");
  return x;
};

abstract class IndexedStore {
  constructor(protected readonly store: Store) {}
  async list(licenceId: bigint) { return (await this.store.get<string[]>(`videos:${licenceId}`)) ?? []; }
  protected async index(licenceId: bigint, hash: string) {
    const l = await this.list(licenceId);
    if (!l.includes(hash)) await this.store.set(`videos:${licenceId}`, [...l, hash]);
  }
  protected async unindex(licenceId: bigint) {
    const l = await this.list(licenceId);
    await this.store.del(`videos:${licenceId}`);
    await this.store.incrBy(`videos:epoch:${licenceId}`, 1);
    if (l.length) await this.store.log("purges", { licenceId: licenceId.toString(), reason: "videos deleted with the licence's media", videos: l, at: new Date().toISOString() });
    return l;
  }
}

export class LocalVideoStore extends IndexedStore implements VideoStore {
  readonly kind = "local" as const;
  private readonly key: Buffer;
  constructor(private readonly dir: string, secret: string, store: Store, private readonly publicUrl: string) {
    super(store);
    this.key = createHash("sha256").update(`video-link:${secret}`).digest();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  private file(licenceId: bigint, hash: string) { return join(this.dir, licenceId.toString(), `${hash.slice(2)}.mp4`); }

  async put(licenceId: bigint, renderHash: string, bytes: Uint8Array) {
    const h = norm(renderHash);
    mkdirSync(join(this.dir, licenceId.toString()), { recursive: true, mode: 0o700 });
    writeFileSync(this.file(licenceId, h), bytes, { mode: 0o600 });
    await this.index(licenceId, h);
  }

  async url(licenceId: bigint, renderHash: string, ttlSeconds = 300) {
    const h = norm(renderHash);
    const epoch = (await this.store.get<number>(`videos:epoch:${licenceId}`)) ?? 0;
    const body = Buffer.from(JSON.stringify({ l: licenceId.toString(), h, e: epoch, x: Math.floor(Date.now() / 1000) + ttlSeconds })).toString("base64url");
    return `${this.publicUrl}/video/${body}.${createHmac("sha256", this.key).update(body).digest("base64url")}`;
  }

  /** Bytes for a link token, or undefined if the link is forged, expired or purged. */
  async resolve(token: string): Promise<Uint8Array | undefined> {
    const [body, mac] = token.split(".");
    if (!body || !mac) return undefined;
    const want = createHmac("sha256", this.key).update(body).digest();
    const got = Buffer.from(mac, "base64url");
    if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined;
    const p = JSON.parse(Buffer.from(body, "base64url").toString()) as { l: string; h: string; e: number; x: number };
    if (p.x < Date.now() / 1000) return undefined;
    if (p.e !== ((await this.store.get<number>(`videos:epoch:${p.l}`)) ?? 0)) return undefined;
    const f = this.file(BigInt(p.l), p.h);
    return existsSync(f) ? new Uint8Array(readFileSync(f)) : undefined;
  }

  async purge(licenceId: bigint) {
    rmSync(join(this.dir, licenceId.toString()), { recursive: true, force: true });
    return (await this.unindex(licenceId)).length;
  }
}

export interface R2Config { accountId: string; bucket: string; accessKeyId: string; secretAccessKey: string }

/** SigV4 query-string presigning for the S3 API (region "auto" on R2). */
export function presignS3(cfg: R2Config, method: "GET" | "PUT" | "DELETE", key: string, expiresSeconds: number, now = new Date()) {
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const date = amzDate.slice(0, 8);
  const scope = `${date}/auto/s3/aws4_request`;
  const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const path = `/${enc(cfg.bucket)}/${key.split("/").map(enc).join("/")}`;
  const q: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${cfg.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresSeconds),
    "X-Amz-SignedHeaders": "host",
  };
  const query = Object.keys(q).sort().map((k) => `${enc(k)}=${enc(q[k]!)}`).join("&");
  const canonical = [method, path, query, `host:${host}`, "", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, createHash("sha256").update(canonical).digest("hex")].join("\n");
  const hmac = (k: Buffer | string, d: string) => createHmac("sha256", k).update(d).digest();
  const signing = hmac(hmac(hmac(hmac(`AWS4${cfg.secretAccessKey}`, date), "auto"), "s3"), "aws4_request");
  return `https://${host}${path}?${query}&X-Amz-Signature=${createHmac("sha256", signing).update(toSign).digest("hex")}`;
}

export class R2VideoStore extends IndexedStore implements VideoStore {
  readonly kind = "r2" as const;
  constructor(private readonly cfg: R2Config, store: Store, private readonly fetchImpl: typeof fetch = fetch) { super(store); }
  private key(licenceId: bigint, h: string) { return `videos/${licenceId}/${h.slice(2)}.mp4`; }

  async put(licenceId: bigint, renderHash: string, bytes: Uint8Array) {
    const h = norm(renderHash);
    const r = await this.fetchImpl(presignS3(this.cfg, "PUT", this.key(licenceId, h), 300), { method: "PUT", body: Buffer.from(bytes), headers: { "content-type": "video/mp4" } });
    if (!r.ok) throw new Error(`R2 upload failed: HTTP ${r.status}`);
    await this.index(licenceId, h);
  }

  async url(licenceId: bigint, renderHash: string, ttlSeconds = 300) {
    const h = norm(renderHash);
    if (!(await this.list(licenceId)).includes(h)) throw new Error("no such video for this licence");
    return presignS3(this.cfg, "GET", this.key(licenceId, h), ttlSeconds);
  }

  async purge(licenceId: bigint) {
    const l = await this.list(licenceId);
    for (const h of l) {
      const r = await this.fetchImpl(presignS3(this.cfg, "DELETE", this.key(licenceId, h), 300), { method: "DELETE" });
      if (!r.ok && r.status !== 404) throw new Error(`R2 delete failed: HTTP ${r.status}`);
    }
    return (await this.unindex(licenceId)).length;
  }
}

export function videoStoreFromEnv(env: Record<string, string | undefined>, store: Store, o: { dataDir: string; secret: string; publicUrl: string }): VideoStore {
  if (env.VIDEO_STORE === "r2") {
    const cfg = { accountId: env.R2_ACCOUNT_ID, bucket: env.R2_BUCKET, accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY };
    if (!cfg.accountId || !cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) throw new Error("VIDEO_STORE=r2 needs R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY");
    return new R2VideoStore(cfg as R2Config, store);
  }
  return new LocalVideoStore(env.VIDEO_DIR ?? join(o.dataDir, "videos"), o.secret, store, o.publicUrl);
}

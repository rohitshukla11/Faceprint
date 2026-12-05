/**
 * Persistent state: per-human quotas, escrow quotes, consumed payments, and the
 * daily cost cap for real image generation. Two backends:
 *   - FileStore: one JSON file under DATA_DIR (local runs, a host with a disk);
 *   - UpstashStore: Upstash Redis REST (free tier), for hosts whose disk is
 *     wiped on restart. Without persistence a restart would reset quotas and caps.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlSeconds?: number): Promise<void>;
  /** Set only if absent. True if this call set it (one winner per key). */
  setIfAbsent<T>(key: string, value: T, ttlSeconds?: number): Promise<boolean>;
  incrBy(key: string, by: number, ttlSeconds?: number): Promise<number>;
  del(key: string): Promise<void>;
  /** Append-only event log (refusals, renders) for the demo. */
  log(stream: string, entry: Record<string, unknown>): Promise<void>;
}

type Entry = { v: unknown; exp?: number };

export class FileStore implements Store {
  private data: Record<string, Entry>;
  private readonly file: string;
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "state.json");
    this.data = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {};
  }
  private live(key: string): Entry | undefined {
    const e = this.data[key];
    if (e?.exp !== undefined && e.exp < Date.now()) { delete this.data[key]; return undefined; }
    return e;
  }
  private flush() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data));
    renameSync(tmp, this.file);
  }
  async get<T>(key: string) { return this.live(key)?.v as T | undefined; }
  async set<T>(key: string, value: T, ttlSeconds?: number) {
    this.data[key] = { v: value, exp: ttlSeconds ? Date.now() + ttlSeconds * 1000 : undefined };
    this.flush();
  }
  async setIfAbsent<T>(key: string, value: T, ttlSeconds?: number) {
    if (this.live(key)) return false;
    await this.set(key, value, ttlSeconds);
    return true;
  }
  async incrBy(key: string, by: number, ttlSeconds?: number) {
    const cur = (this.live(key)?.v as number | undefined) ?? 0;
    const e = this.live(key);
    this.data[key] = { v: cur + by, exp: e?.exp ?? (ttlSeconds ? Date.now() + ttlSeconds * 1000 : undefined) };
    this.flush();
    return cur + by;
  }
  async del(key: string) { delete this.data[key]; this.flush(); }
  async log(stream: string, entry: Record<string, unknown>) {
    appendFileSync(join(this.dir, `${stream}.jsonl`), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
  }
}

/** Upstash Redis over its REST API (no client library). */
export class UpstashStore implements Store {
  constructor(private readonly url: string, private readonly token: string) {}
  private async cmd(...args: (string | number)[]): Promise<unknown> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify(args.map(String)),
    });
    const body = (await res.json()) as { result?: unknown; error?: string };
    if (!res.ok || body.error) throw new Error(`upstash: ${body.error ?? res.status}`);
    return body.result;
  }
  async get<T>(key: string) {
    const r = (await this.cmd("GET", key)) as string | null;
    return r === null ? undefined : (JSON.parse(r) as T);
  }
  async set<T>(key: string, value: T, ttlSeconds?: number) {
    await (ttlSeconds ? this.cmd("SET", key, JSON.stringify(value), "EX", ttlSeconds) : this.cmd("SET", key, JSON.stringify(value)));
  }
  async setIfAbsent<T>(key: string, value: T, ttlSeconds?: number) {
    const r = ttlSeconds
      ? await this.cmd("SET", key, JSON.stringify(value), "NX", "EX", ttlSeconds)
      : await this.cmd("SET", key, JSON.stringify(value), "NX");
    return r === "OK";
  }
  async incrBy(key: string, by: number, ttlSeconds?: number) {
    const n = Number(await this.cmd("INCRBY", key, by));
    if (ttlSeconds && n === by) await this.cmd("EXPIRE", key, ttlSeconds);
    return n;
  }
  async del(key: string) { await this.cmd("DEL", key); }
  async log(stream: string, entry: Record<string, unknown>) {
    await this.cmd("LPUSH", `log:${stream}`, JSON.stringify({ at: new Date().toISOString(), ...entry }));
    await this.cmd("LTRIM", `log:${stream}`, 0, 999);
  }
}

export function storeFromEnv(dataDir: string, env: Record<string, string | undefined> = process.env): Store {
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) return new UpstashStore(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN);
  return new FileStore(dataDir);
}

/** UTC day key, e.g. 2026-12-05. */
export const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);
export const SECONDS_TO_END_OF_DAY = (now = new Date()) =>
  Math.max(60, Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000) + 3600);

/**
 * Video ads: image-to-video with Google Gemini Omni Flash, after the licensed image render.
 *
 *   1. The licensed image is rendered first, through every existing check (Self, quota, licence, do-not list, payment).
 *   2. That GENERATED AD IMAGE is the first frame of a 4 s, 720p, 9:16 clip. The creator's reference photos are never
 *      sent to the video model: generate() only ever receives the rendered ad image.
 *   3. One synchronous Omni call (~20–40 s), no polling, aborted after 90 s.
 *   4. The clip's bytes are kept exactly as returned (Omni's C2PA / SynthID metadata untouched, never re-encoded).
 *
 * Outcomes the render route acts on:
 *   VideoRefusedError  the model declined (e.g. a real-face filter): the route offers a motion preview made with
 *                      ffmpeg from the licensed image, labelled "motion preview, not AI video", at the image price only.
 *   VideoFailedError   an error or the timeout: nothing is settled and an escrow job is refunded.
 *   VideoCapError      today's video cap (4) or the day's total generation spend ($2) is reached: nothing is called.
 *
 * Billable calls go through VideoBudget, persisted per UTC day in the store, shared with the image renderer's spend.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import ffmpegPath from "ffmpeg-static";
import { SECONDS_TO_END_OF_DAY, utcDay, type Store } from "./store.js";

const run = promisify(execFile);

export const VIDEO_LABEL = "AI-generated · licensed likeness";
export const PREVIEW_LABEL = "Motion preview, not AI video";
export const VIDEO_SECONDS = 4;
export const VIDEO_RESOLUTION = "720p";
export const VIDEO_ASPECT = "9:16";
export const VIDEO_TIMEOUT_MS = 90_000;
export const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
export const DEFAULT_VIDEO_MODEL = "gemini-omni-1.2-flash";
/** Gemini API list price for Omni Flash video output (720p ≈ 5,792 tokens per second, $12 per 1M tokens ≈ $0.07/s). */
export const OMNI_PRICING = { usdPerMOutput: 12, tokensPerSecond: 5792 };
/** raised for the demo recording: 5 videos plus retries (was 4) */
export const MAX_VIDEOS_PER_DAY = 8;
/** total generation spend per UTC day, images and videos together */
export const MAX_GENERATION_USD_MICROS_PER_DAY = 3_000_000;

export class VideoRefusedError extends Error {}
export class VideoFailedError extends Error {}
export class VideoCapError extends Error {}

export interface VideoInput {
  /** the rendered ad image: the clip's first frame */
  image: Uint8Array;
  mime: string;
  /** the brand's brief (already screened against the do-not list) */
  brief: string;
}
export interface VideoOutput {
  bytes: Uint8Array;
  mime: "video/mp4";
  model: string;
  seconds: number;
  /** measured (or list-price) cost in USD micros; billable generators only */
  costUsdMicros?: number;
}
export interface VideoGenerator {
  readonly name: string;
  readonly billable: boolean;
  /** cost reserved against the day's cap before each call */
  readonly estimateUsdMicros: number;
  generate(input: VideoInput): Promise<VideoOutput>;
}

/** The motion prompt: the ad image is the exact first frame; written for this pipeline. */
export function videoPrompt(brief: string): string {
  return [
    "This advertising image is the exact first frame. Animate it into a short vertical ad, continuing the action it shows.",
    "Keep the same person, face, hair, outfit, product and setting as in the frame; their face stays visible and recognisable.",
    "Natural, continuous motion for the whole clip (for a runner: a steady running stride along the path, never stopping to pose).",
    "Smooth tracking camera that keeps the person in frame; one continuous shot, no cuts.",
    "Photorealistic footage. Do not add text, captions, logos or watermarks beyond what the frame already shows.",
    `Ad brief: ${brief.trim()}`,
  ].join("\n");
}

/** An MP4 starts with an "ftyp" box (bytes 4–7). */
export const isMp4 = (b: Uint8Array) => b.length > 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70;

type OmniVideoItem = { type?: string; data?: string; uri?: string; mime_type?: string };
type OmniResponse = {
  id?: string;
  status?: string;
  steps?: { type?: string; content?: OmniVideoItem[] }[];
  outputs?: OmniVideoItem[];
  output_video?: OmniVideoItem;
  usage?: { total_output_tokens?: number; output_tokens?: number; total_tokens?: number };
  error?: { message?: string; status?: string };
};

const REFUSAL = /safety|blocked|policy|prohibited|person|people|face|celebrity|likeness|refus|declin|responsible ai|not allowed/i;

function clipOf(r: OmniResponse): OmniVideoItem | undefined {
  const ok = (c?: OmniVideoItem) => !!c && (c.type === undefined || c.type === "video") && !!(c.data || c.uri);
  if (ok(r.output_video)) return r.output_video;
  for (const s of [...(r.steps ?? [])].reverse()) {
    if (s.type === "user_input") break;
    const c = [...(s.content ?? [])].reverse().find(ok);
    if (c) return c;
  }
  return [...(r.outputs ?? [])].reverse().find(ok);
}

/**
 * Gemini Omni Flash over REST (Interactions API, image_to_video), one synchronous call. The key goes in the
 * x-goog-api-key header only and is scrubbed from any error text.
 */
export class OmniVideo implements VideoGenerator {
  readonly name = "omni";
  readonly billable = true;
  readonly estimateUsdMicros: number;
  constructor(
    private readonly apiKey: string,
    readonly model = DEFAULT_VIDEO_MODEL,
    private readonly pricing = OMNI_PRICING,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = VIDEO_TIMEOUT_MS,
  ) {
    this.estimateUsdMicros = Math.ceil(VIDEO_SECONDS * pricing.tokensPerSecond * pricing.usdPerMOutput);
  }

  private scrub(s: string) { return s.split(this.apiKey).join("<key>").slice(0, 300); }

  async generate({ image, mime, brief }: VideoInput): Promise<VideoOutput> {
    let res: Response;
    try {
      res = await this.fetchImpl("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify({
          model: this.model,
          input: [
            { type: "image", data: Buffer.from(image).toString("base64"), mime_type: mime },
            { type: "text", text: videoPrompt(brief) },
          ],
          generation_config: { video_config: { task: "image_to_video" } },
          response_format: { type: "video", duration: `${VIDEO_SECONDS}s`, resolution: VIDEO_RESOLUTION, aspect_ratio: VIDEO_ASPECT },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const err = e as Error;
      if (err.name === "TimeoutError" || err.name === "AbortError") throw new VideoFailedError(`the video model did not answer within ${this.timeoutMs / 1000} s`);
      throw new VideoFailedError(`the video model could not be reached: ${this.scrub(err.message)}`);
    }
    const text = await res.text();
    let body: OmniResponse = {};
    try { body = JSON.parse(text) as OmniResponse; } catch { /* not JSON */ }
    if (!res.ok) {
      const msg = this.scrub(`${body.error?.status ?? ""} ${body.error?.message ?? text}`.trim());
      if (res.status === 400 && REFUSAL.test(msg)) throw new VideoRefusedError(`the video model refused: ${msg}`);
      throw new VideoFailedError(`video model HTTP ${res.status}: ${msg}`);
    }
    const clip = clipOf(body);
    if (!clip) {
      const why = this.scrub(`${body.status ?? ""} ${body.error?.message ?? ""}`.trim()) || "no video returned";
      if (body.status === "failed" && !REFUSAL.test(why)) throw new VideoFailedError(`the video model failed: ${why}`);
      throw new VideoRefusedError(`the video model declined: ${why}`);
    }
    let bytes: Uint8Array;
    if (clip.data) bytes = new Uint8Array(Buffer.from(clip.data, "base64"));
    else {
      const r = await this.fetchImpl(clip.uri!, { headers: { "x-goog-api-key": this.apiKey }, signal: AbortSignal.timeout(60_000) }).catch((e: Error) => {
        throw new VideoFailedError(`downloading the video failed: ${this.scrub(e.message)}`);
      });
      if (!r.ok) throw new VideoFailedError(`downloading the video failed: HTTP ${r.status}`);
      bytes = new Uint8Array(await r.arrayBuffer());
    }
    if (!isMp4(bytes)) throw new VideoFailedError("the video model's answer is not an MP4");
    if (bytes.length > MAX_VIDEO_BYTES) throw new VideoFailedError(`video too large (${bytes.length} bytes)`);
    const reported = body.usage?.total_output_tokens ?? body.usage?.output_tokens;
    const tokens = reported ?? VIDEO_SECONDS * this.pricing.tokensPerSecond;
    console.log(`REAL VIDEO ${this.model}: status ${body.status ?? "?"}, ${bytes.length} bytes, usage ${JSON.stringify(body.usage ?? null)}, ` +
      `${reported !== undefined ? "measured" : "estimated (no usage reported)"} $${(Math.ceil(tokens * this.pricing.usdPerMOutput) / 1e6).toFixed(4)}`);
    return { bytes, mime: "video/mp4", model: this.model, seconds: VIDEO_SECONDS, costUsdMicros: Math.ceil(tokens * this.pricing.usdPerMOutput) };
  }
}

/** Zero-cost stand-in (default when real video is off): a 4 s 720×1280 MP4 made locally with ffmpeg. */
export class MockVideo implements VideoGenerator {
  readonly name = "mock-video";
  readonly billable = false;
  readonly estimateUsdMicros = 0;
  async generate(input: VideoInput): Promise<VideoOutput> {
    return { bytes: await motionPreview(input), mime: "video/mp4", model: "mock", seconds: VIDEO_SECONDS };
  }
}

const RASTER = new Set(["image/png", "image/jpeg", "image/webp"]);

/**
 * A "motion preview": a slow push-in on the licensed image, 4 s, 720×1280, H.264, made with ffmpeg-static (no model
 * call, no cost). A non-raster image (the mock renderer's SVG) becomes a plain gradient clip.
 */
export async function motionPreview({ image, mime }: { image: Uint8Array; mime: string }): Promise<Uint8Array> {
  if (!ffmpegPath) throw new Error("ffmpeg-static has no binary for this platform");
  const dir = mkdtempSync(join(tmpdir(), "faceprint-preview-"));
  try {
    const out = join(dir, "out.mp4");
    const enc = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "24", "-t", String(VIDEO_SECONDS), "-movflags", "+faststart", "-an", out];
    let args: string[];
    if (RASTER.has(mime)) {
      const inp = join(dir, "in");
      writeFileSync(inp, image);
      const frames = VIDEO_SECONDS * 24;
      args = ["-y", "-loglevel", "error", "-loop", "1", "-i", inp, "-vf",
        `scale=1440:2560:force_original_aspect_ratio=increase,crop=1440:2560,zoompan=z='min(zoom+0.0012,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=720x1280:fps=24`,
        "-frames:v", String(frames), ...enc];
    } else {
      args = ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `gradients=s=720x1280:d=${VIDEO_SECONDS}:r=24:c0=0x1f2a44:c1=0x3b6e8f:speed=0.02`, ...enc];
    }
    await run(ffmpegPath as unknown as string, args, { timeout: 60_000 });
    return new Uint8Array(readFileSync(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Persisted daily caps for billable video: at most `maxPerDay` videos, and the day's total generation spend (images
 * + videos) at most `maxUsdMicrosPerDay`. reserve() takes one video and its estimate before the call, or throws
 * VideoCapError and nothing is called; settle() corrects the estimate to the measured cost.
 */
export class VideoBudget {
  constructor(
    private readonly store: Store,
    private readonly caps = { maxPerDay: MAX_VIDEOS_PER_DAY, maxUsdMicrosPerDay: MAX_GENERATION_USD_MICROS_PER_DAY },
  ) {
    if (caps.maxPerDay > MAX_VIDEOS_PER_DAY || caps.maxUsdMicrosPerDay > MAX_GENERATION_USD_MICROS_PER_DAY) throw new Error(`video caps may not exceed ${MAX_VIDEOS_PER_DAY} videos or $${MAX_GENERATION_USD_MICROS_PER_DAY / 1e6} per day`);
  }

  async spentToday(day = utcDay()) {
    const g = async (k: string) => (await this.store.get<number>(k)) ?? 0;
    const videos = await g(`video:count:${day}`), videoUsdMicros = await g(`video:usdMicros:${day}`), imageUsdMicros = await g(`real:usdMicros:${day}`);
    return { videos, videoUsdMicros, imageUsdMicros, totalUsdMicros: videoUsdMicros + imageUsdMicros, maxPerDay: this.caps.maxPerDay, maxUsdMicrosPerDay: this.caps.maxUsdMicrosPerDay };
  }

  /** Why a video can't start now, or null (no reservation: used before asking for payment). */
  async refusal(estimate: number): Promise<string | null> {
    const s = await this.spentToday();
    if (s.videos >= this.caps.maxPerDay) return `today's video cap is reached (${this.caps.maxPerDay} per UTC day)`;
    if (s.totalUsdMicros + estimate > this.caps.maxUsdMicrosPerDay) return `today's generation spend cap is reached ($${this.caps.maxUsdMicrosPerDay / 1e6} per UTC day)`;
    return null;
  }

  async reserve(estimate: number): Promise<{ day: string; estimate: number }> {
    const day = utcDay(), ttl = SECONDS_TO_END_OF_DAY();
    const n = await this.store.incrBy(`video:count:${day}`, 1, ttl);
    const v = await this.store.incrBy(`video:usdMicros:${day}`, estimate, ttl);
    const img = (await this.store.get<number>(`real:usdMicros:${day}`)) ?? 0;
    if (n > this.caps.maxPerDay || v + img > this.caps.maxUsdMicrosPerDay) {
      await this.store.incrBy(`video:count:${day}`, -1);
      await this.store.incrBy(`video:usdMicros:${day}`, -estimate);
      throw new VideoCapError(n > this.caps.maxPerDay ? `today's video cap is reached (${this.caps.maxPerDay} per UTC day)` : `today's generation spend cap is reached ($${this.caps.maxUsdMicrosPerDay / 1e6} per UTC day)`);
    }
    return { day, estimate };
  }

  /** Correct a reservation to the measured cost. A failed call keeps its reservation (it may still bill). */
  async settle(r: { day: string; estimate: number }, measured: number) {
    if (measured !== r.estimate) await this.store.incrBy(`video:usdMicros:${r.day}`, measured - r.estimate);
  }
}

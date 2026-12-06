/**
 * Step 5: produce the image. Pluggable.
 *   - MockRenderer (default): a synthetic placeholder SVG, zero cost, deterministic.
 *   - GeminiRenderer: real image generation, only when RENDER_REAL=1, under a
 *     hard daily cap (images and dollars) persisted in the store. It always asks
 *     for a synthetic person who does not exist. The only face images it sends are
 *     the licence's own reference photos (synthetic, uploaded with signed consent).
 *     Cost per image is measured from the response's token usage.
 */
import { randomUUID } from "node:crypto";
import type { Format } from "@faceprint/chain";
import { SECONDS_TO_END_OF_DAY, utcDay, type Store } from "./store.js";
import { MAX_GENERATION_USD_MICROS_PER_DAY } from "./video.js";

export interface RenderInput {
  licenceId: bigint;
  format: Format;
  prompt: string;
  /** the licence's reference photos (decrypted in memory), if any */
  references?: { bytes: Uint8Array; mime: string }[];
}
export interface RenderOutput {
  bytes: Uint8Array;
  mime: string;
  renderer: string;
  /** measured cost of this image in USD micros (real renderer only) */
  costUsdMicros?: number;
  usage?: { inputTokens: number; outputTokens: number };
}
export interface Renderer {
  readonly name: string;
  render(input: RenderInput): Promise<RenderOutput>;
}

const DIMS: Record<Format, [number, number]> = { "9:16": [540, 960], "1:1": [720, 720], "16:9": [960, 540] };
const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class MockRenderer implements Renderer {
  readonly name = "mock";
  async render({ licenceId, format, prompt, references }: RenderInput): Promise<RenderOutput> {
    const [w, h] = DIMS[format];
    const words = prompt.slice(0, 240).split(/\s+/);
    const lines: string[] = [];
    for (const word of words) {
      const last = lines[lines.length - 1];
      if (last && (last + " " + word).length <= 34) lines[lines.length - 1] = last + " " + word;
      else lines.push(word);
    }
    const refs = references?.length ? `${references.length} reference photo(s) on file` : "no reference photos";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1f2a44"/><stop offset="1" stop-color="#3b6e8f"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/>
<circle cx="${w / 2}" cy="${h * 0.36}" r="${Math.min(w, h) * 0.16}" fill="#d9e3ea" opacity="0.85"/>
<rect x="${w / 2 - Math.min(w, h) * 0.22}" y="${h * 0.52}" width="${Math.min(w, h) * 0.44}" height="${h * 0.16}" rx="24" fill="#d9e3ea" opacity="0.85"/>
<text x="24" y="40" font-family="sans-serif" font-size="18" fill="#fff">FACEPRINT · SYNTHETIC PLACEHOLDER · licence #${licenceId} · ${format}</text>
${lines.slice(0, 6).map((l, i) => `<text x="24" y="${h - 170 + i * 22}" font-family="sans-serif" font-size="16" fill="#fff">${esc(l)}</text>`).join("\n")}
<text x="24" y="${h - 40}" font-family="sans-serif" font-size="13" fill="#cfe">${refs}</text>
<text x="24" y="${h - 16}" font-family="sans-serif" font-size="13" fill="#cfe">Not a real person. Mock render, no model call.</text>
<!-- render ${randomUUID()}: every render is a new image, as with a real model (the registry refuses a renderHash it has settled) -->
</svg>`;
    return { bytes: new TextEncoder().encode(svg), mime: "image/svg+xml", renderer: this.name };
  }
}

export class RenderCapError extends Error {}

/** USD per 1M tokens; defaults for gemini-2.5-flash-image (an image is 1290 output tokens, about $0.039). */
export type GeminiPricing = { inputPerM: number; outputPerM: number };
export const GEMINI_FLASH_IMAGE_PRICING: GeminiPricing = { inputPerM: 0.3, outputPerM: 30 };
/** reserved against the cap before each call, then corrected to the measured cost */
export const RESERVE_MICROS = 60_000;

/**
 * Gemini image generation over REST. Billable: the service enables it only with
 * RENDER_REAL=1. Every call first reserves one image and a cost estimate against
 * the day's persisted cap; over the cap it refuses instead of spending. After the
 * call the reservation is corrected to the cost measured from usageMetadata.
 */
export class GeminiRenderer implements Renderer {
  readonly name = "gemini";
  constructor(
    private readonly apiKey: string,
    private readonly store: Store,
    private readonly caps: { maxImagesPerDay: number; maxUsdMicrosPerDay: number },
    private readonly model = "gemini-2.5-flash-image",
    private readonly pricing: GeminiPricing = GEMINI_FLASH_IMAGE_PRICING,
    private readonly log: (m: string) => void = console.log,
  ) {
    if (caps.maxImagesPerDay > 20 || caps.maxUsdMicrosPerDay > 1_000_000) throw new Error("real-render caps may not exceed 20 images or $1 per day");
  }

  /** Today's spend so far: images and USD micros (persisted). */
  async spentToday() {
    const day = utcDay();
    return { images: (await this.store.get<number>(`real:images:${day}`)) ?? 0, usdMicros: (await this.store.get<number>(`real:usdMicros:${day}`)) ?? 0 };
  }

  async render({ format, prompt, references }: RenderInput): Promise<RenderOutput> {
    const subject = references?.length
      ? "Use the person in the reference photo(s) as the model: same face and look. They are a synthetic, AI-generated adult who does not exist."
      : "The model is a synthetic, AI-generated adult person who does not exist (no real or famous person).";
    return this.generate(`Photorealistic advertising image. ${subject} ${prompt}`, format, references ?? []);
  }

  /** A synthetic reference portrait of an adult who does not exist (counts against the same cap). */
  async syntheticReference(description = "a friendly adult in their thirties"): Promise<RenderOutput> {
    return this.generate(
      `Photorealistic head-and-shoulders portrait of a synthetic, AI-generated adult person who does not exist: ${description}. ` +
        "Neutral background, soft daylight, looking at the camera. Must not resemble any real or famous person.",
      "1:1",
      [],
    );
  }

  private async generate(text: string, format: Format, references: { bytes: Uint8Array; mime: string }[]): Promise<RenderOutput> {
    const day = utcDay();
    const ttl = SECONDS_TO_END_OF_DAY();
    const n = await this.store.incrBy(`real:images:${day}`, 1, ttl);
    const usd = await this.store.incrBy(`real:usdMicros:${day}`, RESERVE_MICROS, ttl);
    // images and videos share one total generation cap (MAX_GENERATION_USD_MICROS_PER_DAY, video.ts)
    const videoUsd = (await this.store.get<number>(`video:usdMicros:${day}`)) ?? 0;
    if (n > this.caps.maxImagesPerDay || usd > this.caps.maxUsdMicrosPerDay || usd + videoUsd > MAX_GENERATION_USD_MICROS_PER_DAY) {
      await this.store.incrBy(`real:images:${day}`, -1);
      await this.store.incrBy(`real:usdMicros:${day}`, -RESERVE_MICROS);
      throw new RenderCapError(`daily real-render cap reached (${this.caps.maxImagesPerDay} images / $${this.caps.maxUsdMicrosPerDay / 1e6})`);
    }
    let measured = RESERVE_MICROS;
    try {
      const parts = [
        ...references.map((r) => ({ inlineData: { mimeType: r.mime, data: Buffer.from(r.bytes).toString("base64") } })),
        { text },
      ];
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: format } } }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!res.ok) throw new Error(`gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const body = (await res.json()) as {
        candidates?: { content?: { parts?: { inlineData?: { mimeType: string; data: string } }[] } }[];
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const inputTokens = body.usageMetadata?.promptTokenCount ?? 0;
      const outputTokens = body.usageMetadata?.candidatesTokenCount ?? 1290;
      // USD per 1M tokens × tokens = USD micros
      measured = Math.ceil(inputTokens * this.pricing.inputPerM + outputTokens * this.pricing.outputPerM);
      const part = body.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
      if (!part?.inlineData) throw new Error("gemini returned no image");
      const today = (await this.spentToday()).usdMicros - RESERVE_MICROS + measured;
      this.log(`REAL IMAGE ${this.model}: ${inputTokens} in + ${outputTokens} out tokens = $${(measured / 1e6).toFixed(4)}; today ${n} image(s), $${(today / 1e6).toFixed(4)}`);
      return {
        bytes: new Uint8Array(Buffer.from(part.inlineData.data, "base64")), mime: part.inlineData.mimeType, renderer: `${this.name}:${this.model}`,
        costUsdMicros: measured, usage: { inputTokens, outputTokens },
      };
    } finally {
      // correct the reservation to the measured cost (a failed call keeps the reservation: it may still bill)
      if (measured !== RESERVE_MICROS) await this.store.incrBy(`real:usdMicros:${day}`, measured - RESERVE_MICROS);
    }
  }
}

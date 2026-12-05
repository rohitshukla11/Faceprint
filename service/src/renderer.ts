/**
 * Step 5: produce the image. Pluggable.
 *   - MockRenderer (default): a synthetic placeholder SVG, zero cost, deterministic.
 *   - GeminiRenderer: real image generation, only when RENDER_REAL=1, under a
 *     hard daily cap (images and dollars) persisted in the store. It always asks
 *     for a synthetic person who does not exist and never sends a face image.
 */
import type { Format } from "@faceprint/chain";
import { SECONDS_TO_END_OF_DAY, utcDay, type Store } from "./store.js";

export interface RenderInput {
  licenceId: bigint;
  format: Format;
  prompt: string;
}
export interface RenderOutput {
  bytes: Uint8Array;
  mime: string;
  renderer: string;
}
export interface Renderer {
  readonly name: string;
  render(input: RenderInput): Promise<RenderOutput>;
}

const DIMS: Record<Format, [number, number]> = { "9:16": [540, 960], "1:1": [720, 720], "16:9": [960, 540] };
const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class MockRenderer implements Renderer {
  readonly name = "mock";
  async render({ licenceId, format, prompt }: RenderInput): Promise<RenderOutput> {
    const [w, h] = DIMS[format];
    const words = prompt.slice(0, 240).split(/\s+/);
    const lines: string[] = [];
    for (const word of words) {
      const last = lines[lines.length - 1];
      if (last && (last + " " + word).length <= 34) lines[lines.length - 1] = last + " " + word;
      else lines.push(word);
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1f2a44"/><stop offset="1" stop-color="#3b6e8f"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/>
<circle cx="${w / 2}" cy="${h * 0.36}" r="${Math.min(w, h) * 0.16}" fill="#d9e3ea" opacity="0.85"/>
<rect x="${w / 2 - Math.min(w, h) * 0.22}" y="${h * 0.52}" width="${Math.min(w, h) * 0.44}" height="${h * 0.16}" rx="24" fill="#d9e3ea" opacity="0.85"/>
<text x="24" y="40" font-family="sans-serif" font-size="18" fill="#fff">FACEPRINT · SYNTHETIC PLACEHOLDER · licence #${licenceId} · ${format}</text>
${lines.slice(0, 6).map((l, i) => `<text x="24" y="${h - 150 + i * 22}" font-family="sans-serif" font-size="16" fill="#fff">${esc(l)}</text>`).join("\n")}
<text x="24" y="${h - 16}" font-family="sans-serif" font-size="13" fill="#cfe">Not a real person. Mock render, no model call.</text>
</svg>`;
    return { bytes: new TextEncoder().encode(svg), mime: "image/svg+xml", renderer: this.name };
  }
}

export class RenderCapError extends Error {}

/**
 * Gemini image generation over REST. Billable: the service enables it only with
 * RENDER_REAL=1, and every call first reserves one image and its cost against the
 * day's cap; over the cap it refuses instead of spending.
 */
export class GeminiRenderer implements Renderer {
  readonly name = "gemini";
  constructor(
    private readonly apiKey: string,
    private readonly store: Store,
    private readonly caps: { maxImagesPerDay: number; maxUsdMicrosPerDay: number; usdMicrosPerImage: number },
    private readonly model = "gemini-2.5-flash-image",
  ) {
    if (caps.maxImagesPerDay > 20 || caps.maxUsdMicrosPerDay > 1_000_000) throw new Error("real-render caps may not exceed 20 images or $1 per day");
  }
  async render({ format, prompt }: RenderInput): Promise<RenderOutput> {
    const day = utcDay();
    const ttl = SECONDS_TO_END_OF_DAY();
    const n = await this.store.incrBy(`real:images:${day}`, 1, ttl);
    const usd = await this.store.incrBy(`real:usdMicros:${day}`, this.caps.usdMicrosPerImage, ttl);
    if (n > this.caps.maxImagesPerDay || usd > this.caps.maxUsdMicrosPerDay) {
      await this.store.incrBy(`real:images:${day}`, -1);
      await this.store.incrBy(`real:usdMicros:${day}`, -this.caps.usdMicrosPerImage);
      throw new RenderCapError(`daily real-render cap reached (${this.caps.maxImagesPerDay} images / $${this.caps.maxUsdMicrosPerDay / 1e6})`);
    }
    const text = `Advertising image of a synthetic, AI-generated adult person who does not exist (no real or famous person). ${prompt}`;
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
      body: JSON.stringify({ contents: [{ parts: [{ text }] }], generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: format } } }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`gemini ${res.status}`);
    const body = (await res.json()) as { candidates?: { content?: { parts?: { inlineData?: { mimeType: string; data: string } }[] } }[] };
    const part = body.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
    if (!part?.inlineData) throw new Error("gemini returned no image");
    return { bytes: new Uint8Array(Buffer.from(part.inlineData.data, "base64")), mime: part.inlineData.mimeType, renderer: this.name };
  }
}

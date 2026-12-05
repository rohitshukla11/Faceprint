/**
 * Faceprint render service: entry point.
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/service start
 * Needs ATTRIBUTION_CODE, SERVICE_PRIVATE_KEY, and FACEPRINT_REGISTRY (else read
 * from deployments/<network>.json). Optional: X402_FACILITATOR_API_KEY (exact
 * scheme settle), UPSTASH_REDIS_REST_URL/TOKEN (persistence on hosts without a
 * disk), RENDER_REAL=1 + GEMINI_API_KEY (billable; capped at 20 images and $1 a day).
 */
import { existsSync, readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { HTTPFacilitatorClient } from "@x402/core/http";
import { NETWORKS, publicClientFor, walletFromEnv } from "@faceprint/chain";
import { createApp } from "./app.js";
import { ViemServiceChain } from "./chain.js";
import { loadConfig } from "./config.js";
import { GeminiRenderer, MockRenderer, type Renderer } from "./renderer.js";
import { SelfVerifier } from "./self.js";
import { storeFromEnv } from "./store.js";

const root = new URL("../../", import.meta.url);
for (const f of [".env", `.env.${process.env.FACEPRINT_CHAIN ?? "celoSepolia"}.keys`]) {
  const p = new URL(f, root);
  if (existsSync(p)) process.loadEnvFile(p);
}
if (!process.env.FACEPRINT_REGISTRY) {
  const dep = new URL(`deployments/${process.env.FACEPRINT_CHAIN === "celo" ? "mainnet" : "sepolia"}.json`, root);
  if (existsSync(dep)) process.env.FACEPRINT_REGISTRY = JSON.parse(readFileSync(dep, "utf8")).registry?.address;
}

const config = loadConfig();
const pub = publicClientFor(config.chain);
const wallet = walletFromEnv("SERVICE_PRIVATE_KEY", config.chain);
const chain = new ViemServiceChain(config.chain, pub as never, wallet as never, config.registry);
const store = storeFromEnv(config.dataDir);

let renderer: Renderer = new MockRenderer();
if (config.renderReal) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("RENDER_REAL=1 needs GEMINI_API_KEY");
  renderer = new GeminiRenderer(key, store, {
    maxImagesPerDay: config.realMaxImagesPerDay,
    maxUsdMicrosPerDay: config.realMaxUsdMicrosPerDay,
    usdMicrosPerImage: Number(process.env.GEMINI_USD_MICROS_PER_IMAGE ?? 39_000),
  }, process.env.GEMINI_IMAGE_MODEL);
  console.log(`REAL RENDERING ON: max ${config.realMaxImagesPerDay} images and $${config.realMaxUsdMicrosPerDay / 1e6} per UTC day`);
}

const facilitator = new HTTPFacilitatorClient({
  url: config.facilitatorUrl,
  ...(config.facilitatorApiKey
    ? { createAuthHeaders: async () => ({ verify: {}, supported: {}, settle: { "X-API-Key": config.facilitatorApiKey! } }) }
    : {}),
});

// settleDirect pulls the creator's share from the service: approve the registry once
const approveTx = await chain.ensureAllowance(NETWORKS[config.chain].token.address, 10n ** 12n);
if (approveTx) console.log(`approved registry for ${NETWORKS[config.chain].token.symbol}: ${approveTx}`);

// Self is read from its own chain (default mainnet), payments from config.chain
const selfPub = config.selfChain === config.chain ? pub : publicClientFor(config.selfChain);
const app = createApp({ config, chain, verifier: new SelfVerifier(config.selfChain, selfPub as never), renderer, store, facilitator });
serve({ fetch: app.fetch, port: config.port }, () =>
  console.log(
    `faceprint-service on :${config.port} (${config.chain}, registry ${config.registry}, service ${chain.serviceAddress}, ` +
      `Self on ${config.selfChain}, renderer ${renderer.name}, exact settle ${config.facilitatorApiKey ? "on" : "off: no X402_FACILITATOR_API_KEY"})`,
  ),
);

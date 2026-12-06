/** Service configuration from the environment. Secrets are read, never logged. */
import { NETWORKS, chainName, type ChainName } from "@faceprint/chain";
import type { Address } from "viem";

export interface ServiceConfig {
  chain: ChainName;
  /**
   * Chain whose Self Agent ID registry vouches for agents. Default Celo mainnet
   * (real documents), independent of where payments settle: on Sepolia the
   * demo pays in test USDC while the humans behind the agents are real.
   */
  selfChain: ChainName;
  port: number;
  /** base URL other agents use to reach this service (for the x402 resource field); includes basePath */
  publicUrl: string;
  /** "" or e.g. "/api": every route is served under it, so agents sign the full path (it is never stripped) */
  basePath: string;
  /** VIDEO_ENABLED=0 refuses video renders (the public deployment: images only) */
  videoEnabled: boolean;
  registry: Address;
  dataDir: string;
  /** renders per human (Self nullifier) per UTC day, across all of that human's agents */
  quotaPerHumanPerDay: number;
  /** escrow quote lifetime */
  escrowQuoteTtlSeconds: number;
  facilitatorUrl: string;
  facilitatorApiKey?: string;
  attributionCode: string;
  renderReal: boolean;
  /** hard caps for billable image generation, persisted per UTC day */
  realMaxImagesPerDay: number;
  realMaxUsdMicrosPerDay: number;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): ServiceConfig {
  const chain = chainName(env);
  const net = NETWORKS[chain];
  const registry = env.FACEPRINT_REGISTRY as Address | undefined;
  if (!registry) throw new Error("FACEPRINT_REGISTRY is required (deployments/<network>.json registry.address)");
  const code = env.ATTRIBUTION_CODE;
  if (!code) throw new Error("ATTRIBUTION_CODE is required");
  const port = Number(env.PORT ?? 8402);
  const basePath = (env.BASE_PATH ?? "").replace(/\/+$/, "");
  if (basePath && !/^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(basePath)) throw new Error("BASE_PATH must look like /api");
  // on Render, RENDER_EXTERNAL_URL is the service's public https origin
  const origin = (env.RENDER_EXTERNAL_URL ?? `http://localhost:${port}`).replace(/\/+$/, "");
  const selfChain = (env.SELF_CHAIN ?? "celo") as ChainName;
  if (selfChain !== "celo" && selfChain !== "celoSepolia") throw new Error("SELF_CHAIN must be celo or celoSepolia");
  return {
    chain,
    selfChain,
    port,
    publicUrl: (env.PUBLIC_URL ?? `${origin}${basePath}`).replace(/\/+$/, ""),
    basePath,
    videoEnabled: env.VIDEO_ENABLED !== "0",
    registry,
    dataDir: env.DATA_DIR ?? "./data",
    quotaPerHumanPerDay: Number(env.QUOTA_PER_HUMAN_PER_DAY ?? 10),
    escrowQuoteTtlSeconds: Number(env.ESCROW_QUOTE_TTL_SECONDS ?? 600),
    facilitatorUrl: env.X402_FACILITATOR_URL ?? net.x402Facilitator,
    facilitatorApiKey: env.X402_FACILITATOR_API_KEY || undefined,
    attributionCode: code,
    renderReal: env.RENDER_REAL === "1",
    realMaxImagesPerDay: Math.min(Number(env.RENDER_REAL_MAX_IMAGES ?? 20), 20),
    realMaxUsdMicrosPerDay: Math.min(Number(env.RENDER_REAL_MAX_USD_MICROS ?? 1_000_000), 1_000_000),
  };
}

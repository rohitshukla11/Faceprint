/**
 * Network by config only: FACEPRINT_CHAIN=celoSepolia (default) | celo picks the
 * chain, the registry (deployments/<net>.json) and the token. ATTRIBUTION_CODE
 * comes from the repo's gitignored .env: browser transactions carry it as their
 * ERC-8021 suffix (it is public on-chain once used), so it is inlined at build.
 */
import { existsSync, readFileSync } from "node:fs";
import type { NextConfig } from "next";

const root = new URL("../", import.meta.url);
const envFile = new URL(".env", root);
if (existsSync(envFile)) process.loadEnvFile(envFile);
const chain = process.env.FACEPRINT_CHAIN === "celo" ? "celo" : "celoSepolia";
const dep = new URL(`deployments/${chain === "celo" ? "mainnet" : "sepolia"}.json`, root);
const deployments = existsSync(dep) ? JSON.parse(readFileSync(dep, "utf8")) : {};
// a licence registered for a synthetic persona (deployments licences[].persona): licence id → persona key
const personas = Object.fromEntries((deployments.licences ?? []).filter((l: { persona?: string }) => l.persona).map((l: { id: string; persona: string }) => [String(l.id), l.persona]));
// one origin: SERVICE_INTERNAL_URL (the service in the same container) is reached through /api/*, unchanged
const internal = process.env.SERVICE_INTERNAL_URL?.replace(/\/+$/, "");

const config: NextConfig = {
  // NEXT_DIST_DIR: a second instance (e.g. mainnet on :3001 beside Sepolia on :3000) needs its own build folder
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  transpilePackages: ["@faceprint/chain"],
  // the workspace packages are ESM TypeScript with ".js" import specifiers (NodeNext): map them to .ts
  webpack: (cfg) => {
    cfg.resolve.extensionAlias = { ".js": [".ts", ".tsx", ".js"] };
    return cfg;
  },
  ...(internal ? {
    rewrites: async () => [{ source: "/api/:path*", destination: `${internal}/api/:path*` }],
    // the brand agent's progress is a server-sent event stream: no gzip buffering, and room for a slow render
    compress: false,
  } : {}),
  agentRules: false,
  devIndicators: false,
  experimental: { agentUpgrade: false, proxyTimeout: 300_000 },
  env: {
    NEXT_PUBLIC_FACEPRINT_CHAIN: chain,
    NEXT_PUBLIC_REGISTRY: deployments.registry?.address ?? "",
    NEXT_PUBLIC_SERVICE_URL: process.env.FACEPRINT_SERVICE_URL ?? "http://localhost:8402",
    NEXT_PUBLIC_ATTRIBUTION_CODE: process.env.ATTRIBUTION_CODE ?? "",
    NEXT_PUBLIC_WC_PROJECT_ID: process.env.WALLETCONNECT_PROJECT_ID ?? "",
    // VIDEO_ENABLED=0 (public deployment): the brief offers images only
    NEXT_PUBLIC_VIDEO_ENABLED: process.env.VIDEO_ENABLED === "0" ? "0" : "1",
    NEXT_PUBLIC_PERSONA_LICENCES: JSON.stringify(personas),
    // mainnet sends from the dashboard need this at build time, like FACEPRINT_MAINNET for scripts
    NEXT_PUBLIC_FACEPRINT_MAINNET: process.env.FACEPRINT_MAINNET ?? "",
  },
};
export default config;

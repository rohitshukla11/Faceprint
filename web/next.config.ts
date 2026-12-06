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

const config: NextConfig = {
  // NEXT_DIST_DIR: a second instance (e.g. mainnet on :3001 beside Sepolia on :3000) needs its own build folder
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  transpilePackages: ["@faceprint/chain"],
  // the workspace packages are ESM TypeScript with ".js" import specifiers (NodeNext): map them to .ts
  webpack: (cfg) => {
    cfg.resolve.extensionAlias = { ".js": [".ts", ".tsx", ".js"] };
    return cfg;
  },
  agentRules: false,
  devIndicators: false,
  experimental: { agentUpgrade: false },
  env: {
    NEXT_PUBLIC_FACEPRINT_CHAIN: chain,
    NEXT_PUBLIC_REGISTRY: deployments.registry?.address ?? "",
    NEXT_PUBLIC_SERVICE_URL: process.env.FACEPRINT_SERVICE_URL ?? "http://localhost:8402",
    NEXT_PUBLIC_ATTRIBUTION_CODE: process.env.ATTRIBUTION_CODE ?? "",
    NEXT_PUBLIC_WC_PROJECT_ID: process.env.WALLETCONNECT_PROJECT_ID ?? "",
    // mainnet sends from the dashboard need this at build time, like FACEPRINT_MAINNET for scripts
    NEXT_PUBLIC_FACEPRINT_MAINNET: process.env.FACEPRINT_MAINNET ?? "",
  },
};
export default config;

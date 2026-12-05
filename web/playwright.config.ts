/**
 * Dashboard end-to-end tests against Celo Sepolia (live service + live chain).
 *   service:  FACEPRINT_CHAIN=celoSepolia DATA_DIR=~/.faceprint/data/celoSepolia pnpm --filter @faceprint/service start
 *   web:      pnpm --filter @faceprint/web dev
 *   tests:    pnpm --filter @faceprint/web test:e2e                 (read-only + refusals)
 *             E2E_SEND=1 pnpm --filter @faceprint/web test:e2e      (+ creator licence, consent upload, revoke: Sepolia txs)
 *             E2E_RENDER=1 …                                         (+ brand render paid from the Altana session)
 * Traces and videos stay off: the test wallet's keys must not land in artifacts.
 */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 240_000,
  expect: { timeout: 60_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "off",
    video: "off",
    screenshot: "off",
    viewport: { width: 1180, height: 900 },
  },
});

import { CHAINS, type ChainName } from "@faceprint/chain/chains";
import { NETWORKS } from "@faceprint/chain/networks";
import type { Address } from "viem";

export const CHAIN_NAME = (process.env.NEXT_PUBLIC_FACEPRINT_CHAIN === "celo" ? "celo" : "celoSepolia") as ChainName;
export const CHAIN = CHAINS[CHAIN_NAME];
export const NET = NETWORKS[CHAIN_NAME];
export const REGISTRY = process.env.NEXT_PUBLIC_REGISTRY as Address;
export const SERVICE_URL = process.env.NEXT_PUBLIC_SERVICE_URL ?? "http://localhost:8402";
/** The service URL other agents use (absolute even when SERVICE_URL is the same-origin "/api"). */
export const serviceEndpoint = (path: string) =>
  SERVICE_URL.startsWith("/") && typeof window !== "undefined" ? `${window.location.origin}${SERVICE_URL}${path}` : `${SERVICE_URL}${path}`;
export const VIDEO_ENABLED = process.env.NEXT_PUBLIC_VIDEO_ENABLED !== "0";
export const ATTRIBUTION_CODE = process.env.NEXT_PUBLIC_ATTRIBUTION_CODE ?? "";
export const WC_PROJECT_ID = process.env.NEXT_PUBLIC_WC_PROJECT_ID ?? "";
/** env handed to tagged.ts / altana.ts in the browser (there is no process.env there) */
export const TX_ENV = { ATTRIBUTION_CODE, FACEPRINT_MAINNET: process.env.NEXT_PUBLIC_FACEPRINT_MAINNET ?? "" };
export const txUrl = (h: string) => `${NET.explorer}/tx/${h}`;
export const addrUrl = (a: string) => `${NET.explorer}/address/${a}`;
export const fmtToken = (atomic: string | bigint, decimals = NET.token.decimals) => {
  const v = BigInt(atomic);
  const whole = v / 10n ** BigInt(decimals);
  const frac = (v % 10n ** BigInt(decimals)).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""} ${NET.token.symbol}`;
};
export const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

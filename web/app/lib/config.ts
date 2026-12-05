import { CHAINS, type ChainName } from "@faceprint/chain/chains";
import { NETWORKS } from "@faceprint/chain/networks";
import type { Address } from "viem";

export const CHAIN_NAME = (process.env.NEXT_PUBLIC_FACEPRINT_CHAIN === "celo" ? "celo" : "celoSepolia") as ChainName;
export const CHAIN = CHAINS[CHAIN_NAME];
export const NET = NETWORKS[CHAIN_NAME];
export const REGISTRY = process.env.NEXT_PUBLIC_REGISTRY as Address;
export const SERVICE_URL = process.env.NEXT_PUBLIC_SERVICE_URL ?? "http://localhost:8402";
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

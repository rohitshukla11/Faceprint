import { createPublicClient, createWalletClient, http, type Chain, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo, celoSepolia } from "viem/chains";

export const CELO_MAINNET_ID = 42220;
export const CELO_SEPOLIA_ID = 11142220;

export const CHAINS = { celo, celoSepolia } as const satisfies Record<string, Chain>;
export type ChainName = keyof typeof CHAINS;

type Env = Record<string, string | undefined>;

/** Defaults to Celo Sepolia: mainnet must be chosen explicitly. */
export function chainName(env: Env = process.env): ChainName {
  const name = env.FACEPRINT_CHAIN ?? "celoSepolia";
  if (!(name in CHAINS)) throw new Error(`FACEPRINT_CHAIN must be one of ${Object.keys(CHAINS).join(", ")}`);
  return name as ChainName;
}

export function getChain(name: ChainName = chainName()): Chain {
  return CHAINS[name];
}

export function rpcUrl(name: ChainName, env: Env = process.env): string | undefined {
  return name === "celo" ? env.CELO_RPC_URL : env.CELO_SEPOLIA_RPC_URL;
}

export function publicClientFor(name: ChainName = chainName(), env: Env = process.env) {
  return createPublicClient({ chain: CHAINS[name], transport: http(rpcUrl(name, env)) });
}

/**
 * Wallet client from a key held in an env var. The key is never logged.
 * Send through `tagged.ts` only; this client must not call send* directly.
 */
export function walletFromEnv(keyVar: string, name: ChainName = chainName(), env: Env = process.env) {
  const key = env[keyVar];
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${keyVar} is unset or not a 32-byte hex key`);
  return createWalletClient({
    account: privateKeyToAccount(key as Hex),
    chain: CHAINS[name],
    transport: http(rpcUrl(name, env)),
  });
}

/** Shared helpers for operational scripts. Never prints secrets. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { formatEther, type Address, type Hash, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chainName, publicClientFor, type ChainName } from "../src/chains.js";
import { NETWORKS } from "../src/networks.js";
import { verifyTagged } from "../src/tagged.js";

export const ROOT = new URL("../../../", import.meta.url);

/** Loads <root>/.env (ATTRIBUTION_CODE etc.) and <root>/.env.<chain>.keys. */
export function loadEnv(): ChainName {
  const name = chainName();
  for (const f of [".env", `.env.${name}.keys`]) {
    const p = new URL(f, ROOT);
    if (existsSync(p)) process.loadEnvFile(p);
  }
  return name;
}

/**
 * The user's own account key lives in .env.celoSepolia.keys (the same wallet on both networks);
 * on mainnet it is read from there, as fund-mainnet.ts and swap-mainnet.ts do. Never printed.
 */
export function loadUserKey(): void {
  if (process.env.USER_PRIVATE_KEY) return;
  const line = readFileSync(new URL(".env.celoSepolia.keys", ROOT), "utf8").split("\n").find((l) => l.startsWith("USER_PRIVATE_KEY="));
  if (!line) throw new Error("USER_PRIVATE_KEY not found in .env.celoSepolia.keys");
  process.env.USER_PRIVATE_KEY = line.slice("USER_PRIVATE_KEY=".length).trim();
}

export function key(name: string): Hex {
  const k = process.env[name];
  if (!k || !/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error(`${name} missing: run keys:gen`);
  return k as Hex;
}
export const addressOf = (keyName: string): Address => privateKeyToAccount(key(keyName)).address;

const deploymentsFile = (name: ChainName) => new URL(`deployments/${name === "celo" ? "mainnet" : "sepolia"}.json`, ROOT);

export function readDeployments(name: ChainName): Record<string, any> {
  const f = deploymentsFile(name);
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : { chainId: NETWORKS[name].chainId };
}

export function writeDeployments(name: ChainName, data: Record<string, any>): void {
  mkdirSync(new URL("deployments/", ROOT), { recursive: true });
  writeFileSync(deploymentsFile(name), JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
}

export const txUrl = (name: ChainName, hash: Hash) => `${NETWORKS[name].explorer}/tx/${hash}`;
export const addressUrl = (name: ChainName, a: Address) => `${NETWORKS[name].explorer}/address/${a}`;

/** Waits for success and checks our attribution tag on-chain (retries: verifyTx returns null on RPC hiccups). */
export async function confirmTagged(name: ChainName, hash: Hash) {
  const client = publicClientFor(name);
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`tx reverted: ${txUrl(name, hash)}`);
  let verdict = await verifyTagged(client, hash);
  for (let i = 0; i < 4 && !verdict.ours; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    verdict = await verifyTagged(client, hash);
  }
  console.log(`  ${verdict.ours ? "tag OK" : "TAG MISSING"} (${verdict.decoded?.codes.join(",") ?? "none"}) ${txUrl(name, hash)}`);
  if (!verdict.ours) throw new Error(`attribution tag not found on ${hash}`);
  return { receipt, tag: verdict.decoded };
}

export async function balances(name: ChainName, addrs: Record<string, Address>) {
  const client = publicClientFor(name);
  const out: Record<string, string> = {};
  for (const [label, a] of Object.entries(addrs)) out[label] = formatEther(await client.getBalance({ address: a }));
  return out;
}

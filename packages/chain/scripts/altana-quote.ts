/**
 * What a brand-new brand wallet (e.g. a running club's) must hold in CELO to grant a Faceprint session,
 * with and without KeyStore registration. Quotes only: a throwaway in-memory
 * key, nothing signed or sent, no funds involved.
 *
 *   FACEPRINT_CHAIN=celo pnpm --filter @faceprint/chain altana:quote
 */
import { formatEther, type Address } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { chainName } from "../src/chains.js";
import { NETWORKS } from "../src/networks.js";
import { altanaClient, createAltanaWallet, faceprintSessionPermissions, quoteFaceprintGrant } from "../src/altana.js";
import { loadEnv, readDeployments } from "./lib.js";

loadEnv();
const name = chainName();
const net = NETWORKS[name];
const registry: Address = readDeployments(name).registry?.address ?? "0x000000000000000000000000000000000000dEaD";
const client = altanaClient(name);
const adminKey = generatePrivateKey(); // throwaway, never stored
const wallet = await createAltanaWallet(client, adminKey);
const permissions = faceprintSessionPermissions({ registry, token: net.token.address, capAtomic: 50_000n, period: "day" });
const expiry = Math.floor(Date.now() / 1000) + 2 * 3600;

const out: Record<string, unknown> = { chain: name, registryUsedForPermissions: registry };
for (const register of [false, true]) {
  const q = await quoteFaceprintGrant(client, { wallet, adminKey, sessionKey: generatePrivateKey(), permissions, expiry, register });
  const needed = q.lines.reduce((s, l) => s + (l.needed ?? 0n) + (l.rootRegistration?.needed ?? 0n), 0n);
  out[`register_${register}`] = {
    celoNeeded: formatEther(needed),
    lines: q.lines.map((l) => ({
      kind: l.kind, via: l.via, fee: l.fee !== undefined ? formatEther(l.fee) : undefined, value: formatEther(l.value),
      needed: formatEther(l.needed), root: l.rootRegistration ? { value: formatEther(l.rootRegistration.value), needed: formatEther(l.rootRegistration.needed) } : undefined,
      reason: l.reason,
    })),
    complete: q.complete,
  };
}
console.log(JSON.stringify(out, null, 2));

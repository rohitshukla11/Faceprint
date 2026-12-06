/**
 * Brand role of the user's account: the account's Altana wallet grants its brand
 * agent a session key that may only approve the network token and call
 * FaceprintRegistry.pay, within a daily spend cap (docs/ACCOUNTS.md).
 *
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain grant:session            # quote only
 *   … grant:session -- --cap=100000 --fee-cap-celo=1 --hours=48 --send
 *
 * - Admin key: BRAND_ALTANA_ADMIN_KEY (kept by the account, never given to the agent).
 * - Session key: BRAND_AGENT_SESSION_KEY in .env.<chain>.keys; generated here if absent
 *   (the key goes to the file, only its address is printed). A key used once cannot
 *   be granted again after a revoke on register:true; this script uses register:false.
 * - Writes the non-secret session parts to .agent/brand-agent.altana-session.json
 *   (gitignored), which the agent CLI rebuilds with its key.
 * Default cap 0.1 USDC/day: with a 0.02 licence one image (0.02) and one video (3×, 0.06)
 * fit; past that the account contract blocks the pay (the "over cap" step of the demo).
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { formatEther, formatUnits, parseEther, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  altanaClient, createAltanaWallet, faceprintSessionPermissions, grantFaceprintSession, quoteFaceprintGrant, sessionToStored,
} from "../src/altana.js";
import { publicClientFor } from "../src/chains.js";
import { NETWORKS } from "../src/networks.js";
import { verifyTagged } from "../src/tagged.js";
import { addressOf, key, loadEnv, readDeployments, ROOT, txUrl } from "./lib.js";

const name = loadEnv();
const net = NETWORKS[name];
const pub = publicClientFor(name);
const d = readDeployments(name);
const registry = d.registry?.address ?? (() => { throw new Error("deploy the registry first"); })();
const arg = (k: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? dflt;
const send = process.argv.includes("--send");
const cap = BigInt(arg("cap", "100000"));
const feeCap = parseEther(arg("fee-cap-celo", "1"));
const expiry = Math.floor(Date.now() / 1000) + Number(arg("hours", "48")) * 3600;
const SESSION_VAR = "BRAND_AGENT_SESSION_KEY";

if (!process.env[SESSION_VAR]) {
  const file = new URL(`.env.${name}.keys`, ROOT);
  if (!send) {
    console.log(`${SESSION_VAR} not set: --send generates it into .env.${name}.keys (quote uses a throwaway key)`);
  } else {
    const k = generatePrivateKey();
    appendFileSync(file, `${SESSION_VAR}=${k}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
    process.env[SESSION_VAR] = k;
    console.log(`generated ${SESSION_VAR} → ${privateKeyToAccount(k).address} (key in .env.${name}.keys)`);
  }
}
const sessionKey: Hex = process.env[SESSION_VAR] ? key(SESSION_VAR) : generatePrivateKey();
const adminKey = key("BRAND_ALTANA_ADMIN_KEY");
const walletAddr = addressOf("BRAND_ALTANA_ADMIN_KEY");

const client = altanaClient(name);
const wallet = await createAltanaWallet(client, adminKey);
if (wallet.address.toLowerCase() !== walletAddr.toLowerCase()) throw new Error("unexpected Altana wallet address");
const permissions = faceprintSessionPermissions({ registry, token: net.token.address, capAtomic: cap, period: "day" });
const celo = await pub.getBalance({ address: walletAddr });
const tokenBal = await pub.readContract({ address: net.token.address, abi: [{ type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] }] as const, functionName: "balanceOf", args: [walletAddr] });
const q = await quoteFaceprintGrant(client, { wallet, adminKey, sessionKey, permissions, expiry, register: false });

console.log(JSON.stringify({
  wallet: walletAddr, sessionSigner: privateKeyToAccount(sessionKey).address, registry, token: `${net.token.symbol} ${net.token.address}`,
  capPerDay: formatUnits(cap, net.token.decimals), relayFeeCapCeloPerDay: formatEther(feeCap), expiry: new Date(expiry * 1000).toISOString(), register: false,
  walletCelo: formatEther(celo), walletToken: formatUnits(tokenBal, net.token.decimals),
  quote: q.lines.map((l) => ({ kind: l.kind, needed: formatEther(l.needed), fee: l.fee !== undefined ? formatEther(l.fee) : undefined, reason: l.reason })),
}, null, 2));
if (!send) { console.log("Quote only. Re-run with --send."); process.exit(0); }

const session = await grantFaceprintSession(client, { wallet, adminKey, sessionKey, permissions, expiry, register: false, feeSpendLimitWei: feeCap });
if (session.status !== "granted") throw new Error(`grant ${session.status}: ${JSON.stringify(session.legs, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
const tag = session.transactionHash ? await verifyTagged(pub, session.transactionHash) : null;
const dir = new URL(".agent/", ROOT);
if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
writeFileSync(new URL(name === "celo" ? "brand-agent.altana-session.celo.json" : "brand-agent.altana-session.json", dir), JSON.stringify({ chain: name, registry, grantTx: session.transactionHash, session: sessionToStored(session) }, null, 2));
console.log(`granted ${session.transactionHash ? txUrl(name, session.transactionHash) : "(no tx)"}; tag ${tag ? "ok" : "n/a"}; stored .agent/${name === "celo" ? "brand-agent.altana-session.celo.json" : "brand-agent.altana-session.json"}`);

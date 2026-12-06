/**
 * Celo mainnet: fund the platform wallets (deployer, service) from the user's own account, tagged transfers.
 * The user's key (USER_PRIVATE_KEY) is read from .env.celoSepolia.keys, where it already lives: the same key is
 * the user's account on both networks. Tops each wallet up to its target; never sends more. Plan only by default.
 *
 *   FACEPRINT_CHAIN=celo pnpm --filter @faceprint/chain fund:mainnet                                   # plan (dry run)
 *   FACEPRINT_CHAIN=celo FACEPRINT_MAINNET=confirm pnpm --filter @faceprint/chain fund:mainnet -- --send
 */
import { existsSync } from "node:fs";
import { formatEther, parseEther, type Address } from "viem";
import { publicClientFor, walletFromEnv } from "../src/chains.js";
import { getAttributionCode, sendTagged } from "../src/tagged.js";
import { ROOT, addressOf, confirmTagged, loadEnv } from "./lib.js";

const name = loadEnv();
if (name !== "celo") throw new Error("fund-mainnet.ts is for Celo mainnet (FACEPRINT_CHAIN=celo)");
getAttributionCode();
const send = process.argv.includes("--send");

// the user's key: only USER_PRIVATE_KEY is taken from the Sepolia keys file (never printed)
if (!process.env.USER_PRIVATE_KEY) {
  const f = new URL(".env.celoSepolia.keys", ROOT);
  if (!existsSync(f)) throw new Error("USER_PRIVATE_KEY not found");
  const line = (await import("node:fs")).readFileSync(f, "utf8").split("\n").find((l) => l.startsWith("USER_PRIVATE_KEY="));
  if (!line) throw new Error("USER_PRIVATE_KEY not found in .env.celoSepolia.keys");
  process.env.USER_PRIVATE_KEY = line.slice("USER_PRIVATE_KEY=".length).trim();
}

const TARGETS: { role: string; keyVar: string; celo: string }[] = [
  // deploy 2.12M gas + setTokenAllowed + setService (0.548 at max fee)
  { role: "deployer / registry owner", keyVar: "DEPLOYER_PRIVATE_KEY", celo: "0.7" },
  // ERC-8004 register 0.158, registry approve ~0.015, settle ~0.055 per render, setAgentURI ~0.09
  { role: "faceprint-service", keyVar: "SERVICE_PRIVATE_KEY", celo: "0.7" },
];

const pub = publicClientFor(name);
const from = walletFromEnv("USER_PRIVATE_KEY", name);
const plan: { role: string; to: Address; celo: bigint }[] = [];
for (const t of TARGETS) {
  const to = addressOf(t.keyVar);
  const bal = await pub.getBalance({ address: to });
  const celo = parseEther(t.celo) > bal ? parseEther(t.celo) - bal : 0n;
  plan.push({ role: t.role, to, celo });
  console.log(`${t.role.padEnd(26)} ${to}  has ${formatEther(bal)}  +${formatEther(celo)} CELO`);
}
const need = plan.reduce((s, p) => s + p.celo, 0n);
const have = await pub.getBalance({ address: from.account.address });
const fees = await pub.estimateFeesPerGas();
const feeEach = 30_000n * fees.maxFeePerGas!; // a tagged CELO transfer: 21k + calldata
console.log(`from your account ${from.account.address}: has ${formatEther(have)} CELO; sends ${formatEther(need)} CELO + ≤ ${formatEther(feeEach * BigInt(plan.filter((p) => p.celo > 0n).length))} CELO fees; keeps ${formatEther(have - need)}`);
if (!send) { console.log("Dry run. Re-run with FACEPRINT_MAINNET=confirm … -- --send."); process.exit(0); }
if (have < need + parseEther("0.05")) throw new Error("your account has too little CELO");
for (const p of plan) if (p.celo > 0n) await confirmTagged(name, await sendTagged(from, { to: p.to, value: p.celo }));
console.log("funded");

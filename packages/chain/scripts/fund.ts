/**
 * Distribute test funds from the deployer to each role (tagged transfers).
 * Celo Sepolia only. Tops each role up to its target; never sends more.
 *
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain fund            # plan
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain fund -- --send [--only=creator-test,brand Self]
 */
import { erc20Abi, formatEther, formatUnits, parseEther, type Address } from "viem";
import { publicClientFor, walletFromEnv } from "../src/chains.js";
import { NETWORKS } from "../src/networks.js";
import { getAttributionCode, sendTagged, writeTagged } from "../src/tagged.js";
import { addressOf, confirmTagged, loadEnv, readDeployments } from "./lib.js";

const name = loadEnv();
if (name !== "celoSepolia") throw new Error("fund.ts is for Celo Sepolia test funds only");
getAttributionCode();
const send = process.argv.includes("--send");
const usdcOnly = process.argv.includes("--usdc-only"); // top up USDC only, e.g. when the deployer is low on CELO
const token = NETWORKS[name].token;
const pub = publicClientFor(name);
const from = walletFromEnv("DEPLOYER_PRIVATE_KEY", name);

// The user's account (creator + brand) is the funding source on Sepolia (same key as the
// deployer), so it is not a target. Retired extra user wallets are swept, not funded.
// CELO targets: register (~0.04) + link (~0.05) + settles; Altana wallet: root + session KeyStore keys (~0.48 incl. margin) + relay fees (~0.6 CELO per grant on Sepolia).
const TARGETS: { role: string; keyVar?: string; address?: () => Address; celo: string; usdc?: bigint }[] = [
  { role: "faceprint-service", keyVar: "SERVICE_PRIVATE_KEY", celo: "0.25" },
  { role: "anon-bot", keyVar: "ANON_BOT_PRIVATE_KEY", celo: "0.08" },
  { role: "brand Altana wallet", keyVar: "BRAND_ALTANA_ADMIN_KEY", celo: "3", usdc: 1_000_000n /* 1 USDC: a USDC-paid relay fee is ~0.6 USDC on Sepolia */ },
  // a second person: registers and revokes licences only, so gas only
  { role: "creator-test", keyVar: "CREATOR_TEST_PRIVATE_KEY", celo: "0.06" },
  // the brand agent's Self key as a plain x402 "exact" payer: EIP-3009 signatures, the facilitator pays gas
  { role: "brand Self key (exact payer)", address: () => readDeployments(name).agents["brand-agent"].selfAgentKey as Address, celo: "0", usdc: 100_000n },
];
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");

const plan: { role: string; to: Address; celo: bigint; usdc: bigint }[] = [];
for (const t of TARGETS.filter((t) => !only || only.some((o) => t.role.startsWith(o)))) {
  const to = t.address ? t.address() : addressOf(t.keyVar!);
  const [celoBal, usdcBal] = await Promise.all([
    pub.getBalance({ address: to }),
    pub.readContract({ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [to] }),
  ]);
  const celo = !usdcOnly && parseEther(t.celo) > celoBal ? parseEther(t.celo) - celoBal : 0n;
  const usdc = t.usdc && t.usdc > usdcBal ? t.usdc - usdcBal : 0n;
  plan.push({ role: t.role, to, celo, usdc });
}
const [fromCelo, fromUsdc] = await Promise.all([
  pub.getBalance({ address: from.account.address }),
  pub.readContract({ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [from.account.address] }),
]);
const needCelo = plan.reduce((s, p) => s + p.celo, 0n);
const needUsdc = plan.reduce((s, p) => s + p.usdc, 0n);
for (const p of plan) console.log(`${p.role.padEnd(20)} ${p.to}  +${formatEther(p.celo)} CELO  +${formatUnits(p.usdc, 6)} ${token.symbol}`);
console.log(`deployer ${from.account.address} has ${formatEther(fromCelo)} CELO, ${formatUnits(fromUsdc, 6)} ${token.symbol}; ` +
  `distributing ${formatEther(needCelo)} CELO + ${formatUnits(needUsdc, 6)} ${token.symbol} (keeps ~0.05 CELO)`);
if (!send) { console.log("Plan only. Re-run with --send."); process.exit(0); }
if (fromCelo < needCelo + parseEther("0.05")) throw new Error("deployer underfunded"); // keep a little for the account's own txs
const sendUsdc = fromUsdc >= needUsdc;
if (!sendUsdc) console.log(`WARNING: deployer has too little ${token.symbol}; sending CELO only. Re-run after topping up.`);

for (const p of plan) {
  if (p.celo > 0n) await confirmTagged(name, await sendTagged(from, { to: p.to, value: p.celo }));
  if (p.usdc > 0n && sendUsdc) await confirmTagged(name, await writeTagged(from, { address: token.address, abi: erc20Abi, functionName: "transfer", args: [p.to, p.usdc] }));
}
console.log("funded");

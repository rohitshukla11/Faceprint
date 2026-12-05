/**
 * B. Standard x402 "exact" end to end on Celo Sepolia (spends test USDC only):
 *   1. anon-bot (no Self Agent ID) → 403 before any 402 (no PAYMENT-REQUIRED header)
 *   2. cafe agent (Self #269 on mainnet) pays with x402 v2 "exact": an EIP-3009 USDC
 *      authorization from a plain wallet (its Self key on Sepolia, no Altana) → facilitator
 *      settles → service settleDirect pays the creator → receipt
 *   pnpm exact:sepolia -- --licence=4 [--url=http://localhost:8402]
 */
import { render } from "../agent/src/cli.js";

process.env.FACEPRINT_CHAIN = "celoSepolia";
const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const url = arg("url", process.env.FACEPRINT_SERVICE_URL ?? "http://localhost:8402");
const licence = arg("licence", "4");
const prompt = "Morning light in a small cafe, a person smiling over a flat white";
const ok = (b: boolean, m: string) => { console.log(`${b ? "PASS" : "FAIL"}  ${m}`); if (!b) process.exitCode = 1; };

const anon = await render({ as: "anon", licence, format: "9:16", prompt, url, quiet: true });
ok(anon.status === 403 && anon.paymentRequiredIssued === false, `1. anon refused before any 402: ${anon.status} ${JSON.stringify(anon.body)}, PAYMENT-REQUIRED issued: ${anon.paymentRequiredIssued}`);

const ex = await render({ as: "cafe", pay: "exact", licence, format: "1:1", prompt, url, quiet: true });
const r = ex.body?.receipt;
ok(ex.status === 200 && r?.scheme === "exact", `2. exact paid + rendered: ${ex.status} ${r ? `payer ${r.payer}, label "${r.label}", facilitator tx ${r.paymentTx}, settleDirect ${r.txHash}` : JSON.stringify(ex.body)}`);

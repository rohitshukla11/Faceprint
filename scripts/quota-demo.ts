/**
 * Per-human limit, on camera (Celo Sepolia, test USDC only).
 * Two Self agents registered by the same person carry the same Self unique-person ID
 * (nullifier), so they share one daily render limit:
 *   agent A (brand-agent)   renders twice: 200, 200
 *   agent B (brand-agent-b) same human:    429 quota_exceeded, refused before any 402
 *
 * Run against a service started with QUOTA_PER_HUMAN_PER_DAY=2 and its own DATA_DIR
 * (a fresh count; see docs/SERVICE.md):
 *   pnpm quota:demo -- --licence=4 [--url=http://localhost:8403]
 */
import { DEMO_IMAGE_PROMPT, render } from "../agent/src/cli.js";

process.env.FACEPRINT_CHAIN = "celoSepolia";
const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const url = arg("url", "http://localhost:8403");
const licence = arg("licence", "4");
const base = { as: "brand" as const, pay: "exact" as const, licence, format: "9:16", prompt: DEMO_IMAGE_PROMPT, url, quiet: true };

const line = (who: string, r: Awaited<ReturnType<typeof render>>) => {
  const b = r.body ?? {};
  const detail = r.status === 200
    ? `rendered by Self agent #${b.receipt?.selfAgentId}, paid ${Number(b.receipt?.amount ?? 0) / 1e6} USDC (facilitator tx ${b.receipt?.paymentTx ?? "?"})`
    : `${b.error ?? ""}${b.limit !== undefined ? ` (limit ${b.limit}/day, used ${b.used})` : ""}; PAYMENT-REQUIRED issued: ${r.paymentRequiredIssued}`;
  console.log(`${who.padEnd(28)} → ${r.status} ${detail}`);
};

console.log(`Per-human limit: same person, two Self agents. Service ${url}, licence #${licence}\n`);
for (const n of [1, 2]) line(`agent A (brand-agent) #${n}`, await render({ ...base, selfAgent: "brand-agent" }));
const b = await render({ ...base, selfAgent: "brand-agent-b" });
line("agent B (brand-agent-b)", b);
const pass = b.status === 429 && b.body?.error === "quota_exceeded" && b.paymentRequiredIssued === false;
console.log(`\n${pass ? "PASS" : "FAIL"}  agent B refused with 429 before any payment: same human, shared limit`);
process.exitCode = pass ? 0 : 1;

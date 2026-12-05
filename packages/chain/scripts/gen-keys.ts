/**
 * Creates any missing local keys in <repo>/.env.<network>.keys (gitignored by
 * `.env*`, mode 0600). Never prints a key: only names and addresses.
 *
 *   pnpm --filter @faceprint/chain keys:gen -- celoSepolia
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";

export const KEY_ROLES = {
  DEPLOYER_PRIVATE_KEY: "registry deployer + owner",
  SERVICE_PRIVATE_KEY: "faceprint-service: ERC-8004 owner + registry service signer",
  CAFE_AGENT_PRIVATE_KEY: "cafe-agent: ERC-8004 owner",
  CAFE_ALTANA_ADMIN_KEY: "cafe-agent Altana wallet admin (wallet address = this EOA)",
  CAFE_SESSION_KEY: "cafe-agent Altana session key (scoped, revocable)",
  CAFE_SESSION_KEY_B: "cafe-agent Altana session key B (register: false variant)",
  CAFE_SESSION_KEY_A2: "cafe-agent Altana session key A2 (register: true rerun; a revoked key stays in the KeyStore)",
  ANON_BOT_PRIVATE_KEY: "anon-bot: ERC-8004 owner, no Self",
  SYNTHETIC_CREATOR_KEY: "synthetic test creator (registers the test licence)",
} as const;

const network = process.argv.slice(2).find((a) => a !== "--") ?? "celoSepolia";
if (network !== "celoSepolia" && network !== "celo") throw new Error("network must be celoSepolia or celo");
const file = new URL(`../../../.env.${network}.keys`, import.meta.url);

const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
const have = new Set(existing.split("\n").map((l) => l.split("=")[0]));
const added: string[] = [];
let out = existing && !existing.endsWith("\n") ? existing + "\n" : existing;
for (const name of Object.keys(KEY_ROLES)) {
  if (have.has(name)) continue;
  out += `${name}=${generatePrivateKey()}\n`;
  added.push(name);
}
writeFileSync(file, out, { mode: 0o600 });
chmodSync(file, 0o600);

const env = Object.fromEntries(
  out.split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
console.log(`keys file: .env.${network}.keys (added: ${added.join(", ") || "none"})`);
for (const [name, role] of Object.entries(KEY_ROLES)) {
  console.log(`${privateKeyToAccount(env[name] as Hex).address}  ${name}  (${role})`);
}

/**
 * Creates any missing local keys in <repo>/.env.<network>.keys (gitignored by
 * `.env*`, mode 0600). Never prints a key: only names and addresses.
 *
 *   pnpm --filter @faceprint/chain keys:gen -- celoSepolia
 *
 * Account model (docs/ACCOUNTS.md): there is one user account type. A user's
 * own wallet is never generated here: USER_PRIVATE_KEY is supplied by that
 * user (on Sepolia, the demo user's wallet; on mainnet each person keeps their
 * own key on their own machine, so the mainnet file has none).
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";

import { KEY_ROLES, RETIRED_KEYS, USER_KEYS } from "./gen-keys-roles.js";

const network = process.argv.slice(2).find((a) => a !== "--") ?? "celoSepolia";
if (network !== "celoSepolia" && network !== "celo") throw new Error("network must be celoSepolia or celo");
const file = new URL(`../../../.env.${network}.keys`, import.meta.url);

const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
const have = new Set(existing.split("\n").map((l) => l.split("=")[0]));
const added: string[] = [];
let out = existing && !existing.endsWith("\n") ? existing + "\n" : existing;
// On mainnet only platform keys live here: a brand's agent keys are made by the service
// (managed agents, sealed with MEDIA_ENCRYPTION_KEY) and its Altana admin key stays in the brand's browser.
const PLATFORM = ["DEPLOYER_PRIVATE_KEY", "SERVICE_PRIVATE_KEY", "ANON_BOT_PRIVATE_KEY", "MEDIA_ENCRYPTION_KEY"];
const toGenerate = Object.keys(KEY_ROLES).filter((n) => network === "celoSepolia" || PLATFORM.includes(n));
for (const name of toGenerate) {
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
const show = (roles: Record<string, string>, missing: string) => {
  for (const [name, role] of Object.entries(roles)) {
    const addr = env[name] ? privateKeyToAccount(env[name] as Hex).address : missing;
    console.log(`${addr}  ${name}  (${role})`);
  }
};
show(Object.fromEntries(Object.entries(KEY_ROLES).filter(([n]) => toGenerate.includes(n) || env[n])), "(missing)");
show(USER_KEYS, network === "celo" ? "(not stored: each user signs with their own wallet)" : "(not set: add your own key)");
show(Object.fromEntries(Object.entries(RETIRED_KEYS).filter(([n]) => env[n])), "");

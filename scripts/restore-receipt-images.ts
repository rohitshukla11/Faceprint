/**
 * Restore receipt images to a (hosted) service from this machine's local image store, e.g. after hosting moved to a
 * fresh disk. Each file is sent only if keccak256(bytes) equals an on-chain receipt's renderHash; the service checks
 * that again and accepts it only from the licence's creator (signed in with USER_PRIVATE_KEY, which never leaves this
 * machine). No transaction. The images are never committed to git.
 *
 *   pnpm tsx scripts/restore-receipt-images.ts --url=https://faceprint.onrender.com/api [--dir=~/.faceprint/data/celo/images] [--send]
 */
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadEnv, loadUserKey } from "../packages/chain/scripts/lib.js";

process.env.FACEPRINT_CHAIN ??= "celo";
loadEnv(); loadUserKey();
const arg = (k: string, d?: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const url = arg("url")?.replace(/\/+$/, "") ?? (() => { throw new Error("--url=<service base, e.g. https://…/api>"); })();
const dir = arg("dir", join(homedir(), ".faceprint", "data", process.env.FACEPRINT_CHAIN === "celo" ? "celo" : "celoSepolia", "images"))!;
const send = process.argv.includes("--send");
const acct = privateKeyToAccount(process.env.USER_PRIVATE_KEY as `0x${string}`);

const files = readdirSync(dir).flatMap((lic) => readdirSync(join(dir, lic)).filter((f) => f.endsWith(".img")).map((f) => ({ lic, f, path: join(dir, lic, f) })));
const plan = await Promise.all(files.map(async ({ lic, f, path }) => {
  const bytes = readFileSync(path);
  const renderHash = keccak256(bytes);
  const named = `0x${f.slice(0, -4)}`;
  const v = await (await fetch(`${url}/verify/${renderHash}`)).json().catch(() => ({}));
  return { licence: lic, renderHash, bytes, hashOk: renderHash === named.toLowerCase(), receipt: v.found ? v.receipt.receiptId : undefined };
}));
for (const p of plan) console.log(`licence #${p.licence} ${p.renderHash.slice(0, 12)}… ${p.bytes.length} bytes · file name matches hash: ${p.hashOk} · on-chain receipt: ${p.receipt ? `#${p.receipt}` : "none"}`);
if (!send) { console.log("Dry run. Add --send to upload."); process.exit(0); }

const ch = await (await fetch(`${url}/auth/challenge?address=${acct.address}`)).json();
const signature = await acct.signMessage({ message: ch.message });
const { token } = await (await fetch(`${url}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: acct.address, issuedAt: ch.issuedAt, nonce: ch.nonce, signature }) })).json();
for (const p of plan.filter((x) => x.hashOk && x.receipt)) {
  const r = await fetch(`${url}/brand/receipt-image`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ renderHash: p.renderHash, base64: p.bytes.toString("base64") }) });
  console.log(`receipt #${p.receipt}: ${r.status} ${JSON.stringify(await r.json())}`);
}

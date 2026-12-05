/**
 * The demo creators on Celo Sepolia: the project's author (his own photo, with his consent) and two synthetic creators
 * (AI-generated faces of people who don't exist). Each gets one active licence and its reference photo, uploaded with a
 * consent signed by that creator's wallet. Idempotent: only what's missing is done.
 *
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain seed:creators            # plan (dry run)
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain seed:creators -- --send  # do it
 *
 * Maya's wallet key is generated on first run into the gitignored .env.celoSepolia.keys (never printed).
 */
import { appendFileSync, readFileSync } from "node:fs";
import { encodeFunctionData, formatEther, parseEther, parseEventLogs, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { publicClientFor, walletFromEnv } from "../src/chains.js";
import { consentMessage, mediaHash } from "../src/consent.js";
import { encodeDoNotList } from "../src/dnl.js";
import { NETWORKS } from "../src/networks.js";
import { faceprintRegistryAbi } from "../src/registry.js";
import { getAttributionCode, sendTagged, tagData, writeTagged } from "../src/tagged.js";
import { ROOT, addressOf, confirmTagged, loadEnv, readDeployments, txUrl } from "./lib.js";

const name = loadEnv();
if (name !== "celoSepolia") throw new Error("seed-creators is for Celo Sepolia only");
getAttributionCode();
const send = process.argv.includes("--send");
const SERVICE = process.env.SERVICE_URL ?? "http://localhost:8402";
const pub = publicClientFor(name);
const net = NETWORKS[name];
const registry = readDeployments(name).registry.address as Address;

const MAYA = "SYNTH_MAYA_PRIVATE_KEY";
if (!process.env[MAYA]) {
  const k = generatePrivateKey();
  appendFileSync(new URL(".env.celoSepolia.keys", ROOT), `\n# synthetic demo creator Maya Lindqvist (Sepolia only)\n${MAYA}=${k}\n`, { mode: 0o600 });
  process.env[MAYA] = k;
  console.log(`generated ${MAYA} (saved to .env.celoSepolia.keys)`);
}

type Seed = { name: string; keyVar: string; face: string; price: bigint; cap: number; days: number; keywords: string[] };
const CREATORS: Seed[] = [
  { name: "Rohit Shukla", keyVar: "USER_PRIVATE_KEY", face: "web/public/creators/rohit.jpg", price: 20_000n, cap: 10, days: 30, keywords: [] },
  { name: "Asha (synthetic)", keyVar: "CREATOR_TEST_PRIVATE_KEY", face: "web/public/synthetic/asha.jpg", price: 10_000n, cap: 10, days: 30, keywords: [] },
  { name: "Maya Lindqvist (synthetic)", keyVar: MAYA, face: "web/public/synthetic/maya.jpg", price: 25_000n, cap: 8, days: 21, keywords: [] },
];
const MAYA_FUNDING = parseEther("0.02");

type Lic = { id: string; revoked: boolean; expiry: number; renderCount: number; renderCap: number; photos: number };
const activeOf = async (a: Address) => {
  const r = (await (await fetch(`${SERVICE}/creator/${a}/licences`)).json()) as { licences: Lic[] };
  const now = Date.now() / 1000;
  return r.licences.find((l) => !l.revoked && l.expiry > now + 86400 && l.renderCount < l.renderCap);
};

const fees = await pub.estimateFeesPerGas();
const plan: string[] = [];
const work: (() => Promise<void>)[] = [];

for (const c of CREATORS) {
  const account = privateKeyToAccount(process.env[c.keyVar] as Hex);
  const bal = await pub.getBalance({ address: account.address });
  let lic = await activeOf(account.address);
  console.log(JSON.stringify({ creator: c.name, address: account.address, celo: formatEther(bal), activeLicence: lic?.id ?? null, photos: lic?.photos ?? 0 }));

  if (!lic) {
    const dnl = encodeDoNotList({ categories: ["politics", "gambling", "minors"], keywords: c.keywords });
    const expiry = BigInt(Math.floor(Date.now() / 1000) + c.days * 86400);
    const args = [net.token.address, c.price, c.cap, 7, dnl.hash, dnl.uri, expiry] as const;
    if (c.keyVar === MAYA && bal < MAYA_FUNDING / 2n) {
      plan.push(`fund ${c.name} with ${formatEther(MAYA_FUNDING)} CELO from the user's account`);
      work.push(async () => {
        const h = await sendTagged(walletFromEnv("DEPLOYER_PRIVATE_KEY", name), { to: account.address, value: MAYA_FUNDING });
        await confirmTagged(name, h);
        console.log(`funded ${c.name}: ${txUrl(name, h)}`);
      });
    } else {
      const gas = await pub.estimateGas({ account: account.address, to: registry, data: tagData(encodeFunctionData({ abi: faceprintRegistryAbi, functionName: "registerLicence", args })) });
      plan.push(`register a licence for ${c.name}: ${Number(c.price) / 1e6} ${net.token.symbol}/render, cap ${c.cap}, ${c.days} days (≤ ${formatEther(gas * fees.maxFeePerGas!)} CELO gas)`);
    }
    work.push(async () => {
      const h = await writeTagged(walletFromEnv(c.keyVar, name), { address: registry, abi: faceprintRegistryAbi, functionName: "registerLicence", args });
      const { receipt } = await confirmTagged(name, h);
      const [log] = parseEventLogs({ abi: faceprintRegistryAbi, eventName: "LicenceRegistered", logs: receipt.logs });
      console.log(`licence #${log?.args.licenceId} for ${c.name}: ${txUrl(name, h)}`);
    });
  }
  if (!lic || lic.photos === 0) {
    plan.push(`upload ${c.face} as ${c.name}'s reference photo, with a consent signed by their wallet`);
    work.push(async () => {
      for (let i = 0; i < 10 && !(lic = await activeOf(account.address)); i++) await new Promise((r) => setTimeout(r, 2000));
      if (!lic) throw new Error(`service does not list ${c.name}'s licence yet; re-run`);
      const bytes = new Uint8Array(readFileSync(new URL(c.face, ROOT)));
      const { terms } = (await (await fetch(`${SERVICE}/licences/${lic.id}/terms`)).json()) as { terms: string };
      const timestamp = Math.floor(Date.now() / 1000);
      const message = consentMessage({ licenceId: BigInt(lic.id), terms, imageHashes: [mediaHash(bytes)], timestamp, chainId: net.chainId });
      const signature = await account.signMessage({ message });
      const r = await fetch(`${SERVICE}/media/${lic.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ images: [{ mime: "image/jpeg", base64: Buffer.from(bytes).toString("base64") }], timestamp, signature }) });
      if (!r.ok) throw new Error(`upload for ${c.name}: ${r.status} ${await r.text()}`);
      console.log(`reference photo for ${c.name} on licence #${lic.id}: consent signed and stored`);
    });
  }
}

console.log(plan.length ? `Plan:\n- ${plan.join("\n- ")}` : "Nothing to do: every creator has an active licence with a reference photo.");
if (!send) { if (plan.length) console.log("Dry run. Re-run with --send."); process.exit(0); }
for (const w of work) await w();
console.log("done");
void addressOf;

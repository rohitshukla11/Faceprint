/**
 * Creator role of the user's account: register or revoke a licence on your own
 * face. Same account that owns the brand agent (docs/ACCOUNTS.md).
 * Amounts are atomic units of the network token (USDC/USDT: 6 decimals).
 *
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain licence -- register --price=20000 --cap=10 --formats=7 --days=7   # dry run
 *   … licence -- register … --send
 *   … licence -- revoke --id=1 [--send]
 *   --as=creator-test   act as the Sepolia second person instead of the user's account
 * Do-not list: --dnl-categories=politics,alcohol,gambling,minors (default) and
 * --dnl-keywords="energy drink,rival brand"; --video=3 allows video at 3× the price; stored on-chain as a data: URI with
 * its keccak256, which the render service checks before matching prompts.
 *
 * Synthetic faces only, except --own-face: the account holder licensing their own face, with consent.
 * --persona=maya|asha: a synthetic persona's licence registered from this account (the website lists it under the
 * persona, with its AI-generated face); recorded once, a second register for the same persona is refused.
 */
import { encodeFunctionData, formatEther, parseEventLogs } from "viem";
import { publicClientFor, walletFromEnv } from "../src/chains.js";
import { DNL_CATEGORIES, encodeDoNotList } from "../src/dnl.js";
import { NETWORKS } from "../src/networks.js";
import { faceprintRegistryAbi } from "../src/registry.js";
import { tagData, writeTagged } from "../src/tagged.js";
import { addressOf, confirmTagged, loadEnv, loadUserKey, readDeployments, txUrl, writeDeployments } from "./lib.js";

const name = loadEnv();
const pub = publicClientFor(name);
const net = NETWORKS[name];
const d = readDeployments(name);
const registry = d.registry?.address ?? (() => { throw new Error("deploy the registry first"); })();
const arg = (k: string, dflt?: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? dflt;
const send = process.argv.includes("--send");
const cmd = process.argv.find((a) => a === "register" || a === "revoke");
if (!cmd) throw new Error("usage: licence -- register|revoke [...] [--send]");

// --as=creator-test: the Sepolia second person (two-person flow); default the user's account
const as = arg("as", "user")!;
if (as !== "user" && as !== "creator-test") throw new Error("--as=user|creator-test");
if (as === "creator-test" && name !== "celoSepolia") throw new Error("creator-test is a Sepolia-only test wallet");
const keyVar = as === "creator-test" ? "CREATOR_TEST_PRIVATE_KEY" : "USER_PRIVATE_KEY";
if (keyVar === "USER_PRIVATE_KEY") loadUserKey();
// --own-face: the creator licenses their own face (with consent), recorded as synthetic:false
const ownFace = process.argv.includes("--own-face");
const persona = arg("persona");
if (persona && !["maya", "asha"].includes(persona)) throw new Error("--persona=maya|asha");
if (persona && ownFace) throw new Error("--persona and --own-face exclude each other");
if (persona && cmd === "register" && (d.licences ?? []).some((l: { persona?: string }) => l.persona === persona))
  throw new Error(`a licence for persona ${persona} is already recorded in deployments; never re-run a send`);
const user = addressOf(keyVar);
const fees = await pub.estimateFeesPerGas();

if (cmd === "register") {
  const price = BigInt(arg("price", "20000")!);
  const cap = Number(arg("cap", "10"));
  const formats = Number(arg("formats", "7"));
  const expiry = BigInt(Math.floor(Date.now() / 1000) + Number(arg("days", "7")) * 86400);
  const split = (v?: string) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const categories = split(arg("dnl-categories", "politics,alcohol,gambling,minors"));
  const bad = categories.filter((c) => !(c in DNL_CATEGORIES));
  if (bad.length) throw new Error(`unknown do-not-list categories: ${bad.join(",")} (known: ${Object.keys(DNL_CATEGORIES).join(",")})`);
  // --video=3 allows 4 s 9:16 videos at price × 3 (licence data document); omitted = no video
  const video = arg("video") ? { allowed: true, multiplier: Number(arg("video")) } : undefined;
  const dnl = encodeDoNotList({ categories: categories as (keyof typeof DNL_CATEGORIES)[], keywords: split(arg("dnl-keywords")), ...(video ? { video } : {}) });
  const args = [net.token.address, price, cap, formats, dnl.hash, dnl.uri, expiry] as const;
  const gas = await pub.estimateGas({ account: user, to: registry, data: tagData(encodeFunctionData({ abi: faceprintRegistryAbi, functionName: "registerLicence", args })) });
  console.log(JSON.stringify({ cmd, creator: user, ...(persona ? { persona } : {}), registry, token: `${net.token.symbol} ${net.token.address}`, priceAtomic: price.toString(), cap, formats, expiry: expiry.toString(), doNotList: dnl.json, doNotListHash: dnl.hash,
    celoAtMaxFee: formatEther(gas * fees.maxFeePerGas!) }));
  if (!send) { console.log("Dry run. Re-run with --send."); process.exit(0); }
  const hash = await writeTagged(walletFromEnv(keyVar, name), { address: registry, abi: faceprintRegistryAbi, functionName: "registerLicence", args });
  const { receipt } = await confirmTagged(name, hash);
  const [log] = parseEventLogs({ abi: faceprintRegistryAbi, eventName: "LicenceRegistered", logs: receipt.logs });
  if (!log) throw new Error(`no LicenceRegistered event in ${hash}`);
  const id = log.args.licenceId;
  console.log(`licence #${id} by ${user}  ${txUrl(name, hash)}`);
  d.licences = [...(d.licences ?? []), { id, registry, creator: user, as, priceAtomic: price, cap, formats, expiry, tx: hash, synthetic: !ownFace,
    ...(ownFace ? { note: "the account holder's own face, with consent" } : {}),
    ...(persona ? { persona, note: `synthetic persona (AI-generated face), registered from the account holder's account` } : {}) }];
  writeDeployments(name, d);
} else {
  const id = BigInt(arg("id") ?? (() => { throw new Error("--id required"); })());
  console.log(JSON.stringify({ cmd, id: id.toString(), creator: user, registry }));
  if (!send) { console.log("Dry run. Re-run with --send."); process.exit(0); }
  const hash = await writeTagged(walletFromEnv(keyVar, name), { address: registry, abi: faceprintRegistryAbi, functionName: "revoke", args: [id] });
  await confirmTagged(name, hash);
  console.log(`revoked #${id}  ${txUrl(name, hash)}`);
}

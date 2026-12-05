/**
 * Creator role of the user's account: register or revoke a licence on your own
 * face. Same account that owns the brand agent (docs/ACCOUNTS.md).
 * Amounts are atomic units of the network token (USDC/USDT: 6 decimals).
 *
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain licence -- register --price=20000 --cap=10 --formats=7 --days=7   # dry run
 *   … licence -- register … --send
 *   … licence -- revoke --id=1 [--send]
 *
 * Synthetic faces only: the do-not list and URI here describe a synthetic persona.
 */
import { encodeFunctionData, formatEther, keccak256, parseEventLogs, toHex } from "viem";
import { publicClientFor, walletFromEnv } from "../src/chains.js";
import { NETWORKS } from "../src/networks.js";
import { faceprintRegistryAbi } from "../src/registry.js";
import { tagData, writeTagged } from "../src/tagged.js";
import { addressOf, confirmTagged, loadEnv, readDeployments, txUrl, writeDeployments } from "./lib.js";

const name = loadEnv();
const pub = publicClientFor(name);
const net = NETWORKS[name];
const d = readDeployments(name);
const registry = d.registry?.address ?? (() => { throw new Error("deploy the registry first"); })();
const arg = (k: string, dflt?: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? dflt;
const send = process.argv.includes("--send");
const cmd = process.argv.find((a) => a === "register" || a === "revoke");
if (!cmd) throw new Error("usage: licence -- register|revoke [...] [--send]");

const user = addressOf("USER_PRIVATE_KEY");
const fees = await pub.estimateFeesPerGas();

if (cmd === "register") {
  const price = BigInt(arg("price", "20000")!);
  const cap = Number(arg("cap", "10"));
  const formats = Number(arg("formats", "7"));
  const expiry = BigInt(Math.floor(Date.now() / 1000) + Number(arg("days", "7")) * 86400);
  const dnl = arg("dnl", "Synthetic test persona. Do not use for: politics, alcohol, gambling, minors.")!;
  const args = [net.token.address, price, cap, formats, keccak256(toHex(dnl)), "data:text/plain,synthetic-do-not-list", expiry] as const;
  const gas = await pub.estimateGas({ account: user, to: registry, data: tagData(encodeFunctionData({ abi: faceprintRegistryAbi, functionName: "registerLicence", args })) });
  console.log(JSON.stringify({ cmd, creator: user, registry, token: `${net.token.symbol} ${net.token.address}`, priceAtomic: price.toString(), cap, formats, expiry: expiry.toString(),
    celoAtMaxFee: formatEther(gas * fees.maxFeePerGas!) }));
  if (!send) { console.log("Dry run. Re-run with --send."); process.exit(0); }
  const hash = await writeTagged(walletFromEnv("USER_PRIVATE_KEY", name), { address: registry, abi: faceprintRegistryAbi, functionName: "registerLicence", args });
  const { receipt } = await confirmTagged(name, hash);
  const [log] = parseEventLogs({ abi: faceprintRegistryAbi, eventName: "LicenceRegistered", logs: receipt.logs });
  if (!log) throw new Error(`no LicenceRegistered event in ${hash}`);
  const id = log.args.licenceId;
  console.log(`licence #${id} by ${user}  ${txUrl(name, hash)}`);
  d.licences = [...(d.licences ?? []), { id, registry, creator: user, priceAtomic: price, cap, formats, expiry, tx: hash, synthetic: true }];
  writeDeployments(name, d);
} else {
  const id = BigInt(arg("id") ?? (() => { throw new Error("--id required"); })());
  console.log(JSON.stringify({ cmd, id: id.toString(), creator: user, registry }));
  if (!send) { console.log("Dry run. Re-run with --send."); process.exit(0); }
  const hash = await writeTagged(walletFromEnv("USER_PRIVATE_KEY", name), { address: registry, abi: faceprintRegistryAbi, functionName: "revoke", args: [id] });
  await confirmTagged(name, hash);
  console.log(`revoked #${id}  ${txUrl(name, hash)}`);
}

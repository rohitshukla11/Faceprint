/**
 * Point faceprint-service's ERC-8004 registration at its hosted API: reads the record on-chain, adds (or replaces) one
 * service entry { name: "api", endpoint }, keeps every other field as it is, and sends setAgentURI once, tagged.
 * Dry run by default; the send is recorded in deployments/<net>.json (agents.faceprint-service.endpointTx) and
 * never repeated.
 *
 *   FACEPRINT_CHAIN=celo pnpm --filter @faceprint/chain set:endpoint -- --endpoint=https://faceprint.onrender.com/api
 *   FACEPRINT_CHAIN=celo FACEPRINT_MAINNET=confirm … set:endpoint -- --endpoint=… --send
 * Never prints keys.
 */
import { encodeFunctionData, formatEther } from "viem";
import { publicClientFor, walletFromEnv } from "../src/chains.js";
import { fromDataUri, identityRegistryAbi, toDataUri, type RegistrationRecord } from "../src/erc8004.js";
import { NETWORKS } from "../src/networks.js";
import { tagData, writeTagged } from "../src/tagged.js";
import { addressOf, confirmTagged, loadEnv, readDeployments, txUrl, writeDeployments } from "./lib.js";

const name = loadEnv();
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const send = process.argv.includes("--send");
const endpoint = arg("endpoint");
if (!endpoint || !/^https:\/\/[a-z0-9.-]+\/api$/.test(endpoint)) throw new Error("--endpoint=https://<host>/api required");
if (send && name === "celo" && process.env.FACEPRINT_MAINNET !== "confirm") throw new Error("mainnet send without FACEPRINT_MAINNET=confirm");

const net = NETWORKS[name];
const pub = publicClientFor(name);
const d = readDeployments(name);
const rec = d.agents["faceprint-service"];
const id = BigInt(rec.erc8004AgentId);
const owner = addressOf("SERVICE_PRIVATE_KEY");
if (owner.toLowerCase() !== String(rec.owner).toLowerCase()) throw new Error("SERVICE_PRIVATE_KEY is not the recorded owner");
const onchainOwner = await pub.readContract({ address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "ownerOf", args: [id] });
if (onchainOwner.toLowerCase() !== owner.toLowerCase()) throw new Error(`agent #${id} is owned by ${onchainOwner}, not the service key`);

const currentUri = await pub.readContract({ address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "tokenURI", args: [id] });
const current = fromDataUri(currentUri);
const next: RegistrationRecord = { ...current, services: [...(current.services ?? []).filter((s) => s.name !== "api"), { name: "api", endpoint }] };
const uri = toDataUri(next);
const fees = await pub.estimateFeesPerGas();
const gas = await pub.estimateGas({ account: owner, to: net.erc8004.identity, data: tagData(encodeFunctionData({ abi: identityRegistryAbi, functionName: "setAgentURI", args: [id, uri] })) });

console.log(JSON.stringify({
  agent: "faceprint-service", agentId: id.toString(), owner, registry: net.erc8004.identity,
  servicesBefore: current.services, servicesAfter: next.services,
  otherFieldsUnchanged: JSON.stringify({ ...current, services: undefined }) === JSON.stringify({ ...next, services: undefined }),
  endpointExact: next.services?.find((s) => s.name === "api")?.endpoint === endpoint ? endpoint : "MISMATCH",
  estimatedGas: gas.toString(), celoAtMaxFee: formatEther(gas * fees.maxFeePerGas!), ownerBalance: formatEther(await pub.getBalance({ address: owner })),
  done: rec.endpointTx ?? null,
}, null, 2));
if (currentUri === uri) { console.log("on-chain record already current: nothing to send"); process.exit(0); }
if (!send) { console.log("Dry run. Add --send (mainnet: with FACEPRINT_MAINNET=confirm)."); process.exit(0); }
if (rec.endpointTx) throw new Error(`already sent: ${rec.endpointTx}; never re-run a send`);

rec.endpointTx = "pending"; writeDeployments(name, d);
const hash = await writeTagged(walletFromEnv("SERVICE_PRIVATE_KEY", name), { address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "setAgentURI", args: [id, uri] });
rec.endpointTx = hash; rec.endpoint = endpoint; writeDeployments(name, d);
await confirmTagged(name, hash);
const after = fromDataUri(await pub.readContract({ address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "tokenURI", args: [id] }));
console.log(JSON.stringify({ tx: txUrl(name, hash), servicesOnChain: after.services }, null, 2));

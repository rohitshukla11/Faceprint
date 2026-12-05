/**
 * Deploy FaceprintRegistry through the tagged sender (never forge --broadcast),
 * then allow the network's payment token and register the service signer.
 *
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain deploy:registry            # dry run
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain deploy:registry -- --send  # send
 *
 * Mainnet sends also need FACEPRINT_MAINNET=confirm (enforced in tagged.ts).
 * Run `forge build` in contracts/ first.
 */
import { readFileSync } from "node:fs";
import { fromDataSuffix } from "@celo/attribution-tags";
import { encodeDeployData, formatEther, type Abi, type Hex } from "viem";
import { publicClientFor, walletFromEnv } from "../src/chains.js";
import { NETWORKS } from "../src/networks.js";
import { faceprintRegistryAbi } from "../src/registry.js";
import { deployTagged, getAttributionCode, tagData, writeTagged } from "../src/tagged.js";
import { addressOf, addressUrl, confirmTagged, loadEnv, readDeployments, writeDeployments, ROOT } from "./lib.js";

const name = loadEnv();
const send = process.argv.includes("--send");
const net = NETWORKS[name];
const artifact = JSON.parse(
  readFileSync(new URL("contracts/out/FaceprintRegistry.sol/FaceprintRegistry.json", ROOT), "utf8"),
) as { abi: Abi; bytecode: { object: Hex } };

getAttributionCode(); // fail fast
const wallet = walletFromEnv("DEPLOYER_PRIVATE_KEY", name);
const owner = wallet.account.address;
const service = addressOf("SERVICE_PRIVATE_KEY");
const client = publicClientFor(name);

const deployData = tagData(encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args: [owner] }));
const [deployGas, fees, balance] = await Promise.all([
  client.estimateGas({ account: owner, data: deployData }),
  client.estimateFeesPerGas(),
  client.getBalance({ address: owner }),
]);
const FOLLOW_UP_GAS = 60_000n; // setTokenAllowed / setService each (~47k measured in forge)
const totalGas = deployGas + 2n * FOLLOW_UP_GAS;
const celoNeeded = totalGas * fees.maxFeePerGas!;

console.log(JSON.stringify({
  mode: send ? "SEND" : "dry-run",
  chain: name,
  chainId: net.chainId,
  deployer: owner,
  steps: [
    { call: "deploy FaceprintRegistry(initialOwner)", initialOwner: owner, estimatedGas: deployGas.toString() },
    { call: "setTokenAllowed(token, true)", token: `${net.token.symbol} ${net.token.address}`, estimatedGas: `~${FOLLOW_UP_GAS}` },
    { call: "setService(service, true)", service, estimatedGas: `~${FOLLOW_UP_GAS}` },
  ],
  attribution: fromDataSuffix(deployData),
  maxFeePerGasGwei: Number(fees.maxFeePerGas!) / 1e9,
  celoNeededAtMaxFee: formatEther(celoNeeded),
  deployerBalance: formatEther(balance),
}, null, 2));

if (!send) {
  console.log("Dry run only. Re-run with --send after review.");
  process.exit(0);
}
if (balance < celoNeeded) throw new Error(`deployer needs ~${formatEther(celoNeeded)} CELO, has ${formatEther(balance)}`);

console.log("deploying…");
const deployHash = await deployTagged(wallet, { abi: artifact.abi, bytecode: artifact.bytecode.object, args: [owner] });
const { receipt } = await confirmTagged(name, deployHash);
const registry = receipt.contractAddress!;
console.log(`  registry ${addressUrl(name, registry)}`);

const setup: Record<string, string> = {};
for (const [label, functionName, args] of [
  ["setTokenAllowed", "setTokenAllowed", [net.token.address, true]],
  ["setService", "setService", [service, true]],
] as const) {
  const hash = await writeTagged(wallet, { address: registry, abi: faceprintRegistryAbi, functionName, args });
  await confirmTagged(name, hash);
  setup[label] = hash;
}

const d = readDeployments(name);
// Keep a record of any registry this one replaces (its txs stay valid evidence).
if (d.registry?.address && d.registry.address.toLowerCase() !== registry.toLowerCase()) {
  d.previousRegistries = [...(d.previousRegistries ?? []), { ...d.registry, replacedAt: new Date().toISOString() }];
}
d.registry = {
  address: registry,
  owner,
  service,
  token: net.token,
  deployTx: deployHash,
  block: receipt.blockNumber,
  setupTxs: setup,
  attributionVerified: true,
  sourceVerified: false,
};
writeDeployments(name, d);
console.log(`recorded in deployments/${name === "celo" ? "mainnet" : "sepolia"}.json`);

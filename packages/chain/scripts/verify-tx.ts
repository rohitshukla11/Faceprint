/**
 * Evidence helper: for each tx hash, status, attribution tag, and any Faceprint
 * registry events; optional token balances of addresses.
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain verify:tx -- 0xabc… 0xdef… [--balances=0x1,0x2]
 */
import { erc20Abi, formatUnits, parseEventLogs, type Address, type Hash } from "viem";
import { publicClientFor } from "../src/chains.js";
import { NETWORKS } from "../src/networks.js";
import { faceprintRegistryAbi } from "../src/registry.js";
import { verifyTagged } from "../src/tagged.js";
import { loadEnv, txUrl } from "./lib.js";

const name = loadEnv();
const pub = publicClientFor(name);
const token = NETWORKS[name].token;
const args = process.argv.slice(2).filter((a) => a !== "--");
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

for (const h of args.filter((a) => /^0x[0-9a-fA-F]{64}$/.test(a)) as Hash[]) {
  const r = await pub.waitForTransactionReceipt({ hash: h, timeout: 60_000 });
  const tag = await verifyTagged(pub, h);
  const events = parseEventLogs({ abi: faceprintRegistryAbi, logs: r.logs }).map((e) => ({ event: e.eventName, ...e.args }));
  console.log(json({ tx: txUrl(name, h), status: r.status, from: r.from, tag: tag.ours ? tag.decoded?.codes : "MISSING", events }));
}
const bal = args.find((a) => a.startsWith("--balances="))?.slice(11).split(",") as Address[] | undefined;
for (const a of bal ?? []) {
  const b = await pub.readContract({ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [a] });
  console.log(`${a} ${formatUnits(b, token.decimals)} ${token.symbol}`);
}

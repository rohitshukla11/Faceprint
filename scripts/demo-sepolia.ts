/**
 * End-to-end demo on Celo Sepolia (spends testnet CELO/USDC only):
 *   0. the user's account registers a fresh synthetic licence (creator role)
 * Self Agent IDs are checked on Celo mainnet (SELF_CHAIN, default celo); money stays on Sepolia.
 *   1. anon-bot (no Self Agent ID)            → 403 unverified_agent
 *   2. cafe agent (Self + Altana escrow)      → paid, rendered, receipt (settle tx tagged)
 *   3. cafe agent again                       → blocked: over its Altana daily spend cap
 *   4. creator revokes the licence; cafe agent → 403 revoked
 *
 *   pnpm demo:sepolia                         # plan only: checks prerequisites, sends nothing
 *   pnpm demo:sepolia -- --send [--url http://localhost:8402]
 * The service must be running (pnpm --filter @faceprint/service start).
 * Synthetic faces only: the mock renderer draws a labelled placeholder.
 */
import { existsSync } from "node:fs";
import { formatUnits, parseEventLogs, type Hash } from "viem";
import { render, selfSessionFile } from "../agent/src/cli.js";
import { encodeDoNotList } from "../packages/chain/src/dnl.js";
import { publicClientFor, walletFromEnv } from "../packages/chain/src/chains.js";
import { NETWORKS } from "../packages/chain/src/networks.js";
import { faceprintRegistryAbi } from "../packages/chain/src/registry.js";
import { verifyTagged, writeTagged } from "../packages/chain/src/tagged.js";
import { addressOf, confirmTagged, loadEnv, readDeployments, txUrl } from "../packages/chain/scripts/lib.js";

process.env.FACEPRINT_CHAIN = "celoSepolia";
const name = loadEnv();
const net = NETWORKS[name];
const pub = publicClientFor(name);
const d = readDeployments(name);
const registry = d.registry.address as `0x${string}`;
const argv = process.argv.slice(2);
const send = argv.includes("--send");
const url = argv.find((a) => a.startsWith("--url="))?.slice(6) ?? process.env.FACEPRINT_SERVICE_URL ?? "http://localhost:8402";
const PRICE = 20_000n; // 0.02 USDC; the agent's session cap is 0.03/day, so one render fits
const PROMPT = "Morning light in a small cafe, a person smiling over a flat white, warm tones";
const ok = (b: boolean, m: string) => { console.log(`${b ? "PASS" : "FAIL"}  ${m}`); if (!b) process.exitCode = 1; };

// prerequisites
const health = await fetch(new URL("/health", url)).then((r) => r.json()).catch(() => null);
const pre = {
  service: health ? `${url} up (${JSON.stringify(health)})` : `NOT reachable at ${url}`,
  selfSession: `${selfSessionFile()}: ${existsSync(new URL(`../${selfSessionFile()}`, import.meta.url)) ? "present" : "missing"}`,
  altanaSession: existsSync(new URL("../.agent/cafe-agent.altana-session.json", import.meta.url)),
  cafeErc8004: d.agents?.["cafe-agent"]?.erc8004AgentId,
  cafeSelfAgentId: d.agents?.["cafe-agent"]?.selfAgentId ?? "pending QR scan",
  user: addressOf("USER_PRIVATE_KEY"),
};
console.log(JSON.stringify(pre, null, 2));
if (!send) { console.log("Plan only. Re-run with --send once the service is up and both sessions exist."); process.exit(0); }
if (!health) throw new Error("start the service first");

// 0. fresh licence from the user's account (creator role)
const dnl = encodeDoNotList({ categories: ["politics", "alcohol", "gambling", "minors"], keywords: [] });
const user = walletFromEnv("USER_PRIVATE_KEY", name);
const expiry = BigInt(Math.floor(Date.now() / 1000) + 86400);
const regTx = await writeTagged(user, { address: registry, abi: faceprintRegistryAbi, functionName: "registerLicence",
  args: [net.token.address, PRICE, 10, 7, dnl.hash, dnl.uri, expiry] });
const { receipt } = await confirmTagged(name, regTx);
const licenceId = parseEventLogs({ abi: faceprintRegistryAbi, eventName: "LicenceRegistered", logs: receipt.logs })[0]!.args.licenceId.toString();
console.log(`0. licence #${licenceId}: ${formatUnits(PRICE, 6)} ${net.token.symbol}/render, do-not list ${dnl.json}`);

// 1. anon refused
const r1 = await render({ as: "anon", licence: licenceId, format: "9:16", prompt: PROMPT, url, quiet: true });
ok(r1.status === 403 && r1.body.error === "unverified_agent", `1. anon-bot refused: ${r1.status} ${JSON.stringify(r1.body)}`);

// 2. cafe paid
const r2 = await render({ as: "cafe", licence: licenceId, format: "9:16", prompt: PROMPT, url, out: "demo-render.svg" });
const rc = r2.body.receipt;
ok(r2.status === 200 && !!rc, `2. cafe paid + rendered: ${r2.status} ${rc ? `label "${rc.label}", ${rc.amount} atomic, renderHash ${rc.renderHash}` : JSON.stringify(r2.body)}`);
if (rc) {
  for (const [what, h] of [["pay (Altana intent)", r2.payTx], ["settle (service)", rc.txHash]] as const) {
    const v = await verifyTagged(pub, h as Hash);
    ok(v.ours, `   ${what} tagged ${v.decoded?.codes.join(",")}: ${txUrl(name, h as Hash)}`);
  }
}

// 3. over the agent's daily spend cap
const r3 = await render({ as: "cafe", licence: licenceId, format: "1:1", prompt: PROMPT, url, quiet: true });
ok(r3.status !== 200 && r3.step === "pay", `3. second render blocked at payment: ${JSON.stringify(r3.body)}`);

// 4. revoke, then refused
const revTx = await writeTagged(user, { address: registry, abi: faceprintRegistryAbi, functionName: "revoke", args: [BigInt(licenceId)] });
await confirmTagged(name, revTx);
const r4 = await render({ as: "cafe", licence: licenceId, format: "9:16", prompt: PROMPT, url, quiet: true });
ok(r4.status === 403 && r4.body.error === "revoked", `4. after revoke: ${r4.status} ${JSON.stringify(r4.body)}`);

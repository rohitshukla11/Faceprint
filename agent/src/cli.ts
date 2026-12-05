/**
 * Brand agent CLI.
 *   pnpm --filter @faceprint/agent render -- --as cafe --licence 2 --format 9:16 --prompt "…" [--url http://localhost:8402] [--out out.svg]
 *
 * --as cafe: signs every request with its Self Agent ID key. Self lives on SELF_CHAIN
 *   (default celo mainnet: real documents) even when payments run on Sepolia:
 *   .self/cafe-agent.mainnet.session.json (mainnet) or .self/cafe-agent.session.json (testnet),
 *   names its ERC-8004 identity (deployments: cafe-agent), and on 402 pays the
 *   faceprint-escrow job from the account's Altana wallet with its session key
 *   (CAFE_AGENT_SESSION_KEY + .agent/cafe-agent.altana-session.json from grant:session):
 *   approve + FaceprintRegistry.pay in one tagged intent, then retries with the tx hash.
 * --as anon: the anon-bot. No Self Agent ID: sends no Self signature, gets refused.
 *
 * Never prints keys.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { SelfAgent } from "@selfxyz/agent-sdk";
import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { BuilderCodeClientExtension } from "@x402/extensions/builder-code";
import { privateKeyToAccount } from "viem/accounts";
import { encodeFunctionData, erc20Abi, type Address, type Hex } from "viem";
import { chainName, faceprintRegistryAbi, type ChainName } from "@faceprint/chain";
import { altanaClient, altanaErrorOf, executeAsSession, sessionFromStored, type StoredSession } from "@faceprint/chain/altana";

const ROOT = new URL("../../", import.meta.url);
export const ESCROW_SCHEME = "faceprint-escrow";

export type RenderArgs = {
  as: "cafe" | "anon"; licence: string; format: string; prompt: string; url: string; out?: string; quiet?: boolean;
  /** escrow (default): Altana session pays FaceprintRegistry.pay. exact: standard x402 from a plain wallet (the agent's Self key). */
  pay?: "escrow" | "exact";
};
export type RenderResult = { status: number; body: any; step: "request" | "pay" | "retry"; payTx?: Hex; paymentRequiredIssued?: boolean };

export function loadAgentEnv(): ChainName {
  const name = chainName();
  for (const f of [".env", `.env.${name}.keys`]) {
    const p = new URL(f, ROOT);
    if (existsSync(p)) process.loadEnvFile(p);
  }
  return name;
}

const json = (p: URL) => JSON.parse(readFileSync(p, "utf8"));
const deployments = (name: ChainName) => json(new URL(`deployments/${name === "celo" ? "mainnet" : "sepolia"}.json`, ROOT));

export const selfChain = (): ChainName => ((process.env.SELF_CHAIN ?? "celo") === "celoSepolia" ? "celoSepolia" : "celo");
export const selfSessionFile = (c: ChainName = selfChain()) => `.self/cafe-agent${c === "celo" ? ".mainnet" : ""}.session.json`;

function selfKey(): Hex {
  const c = selfChain();
  const p = new URL(selfSessionFile(c), ROOT);
  if (!existsSync(p)) throw new Error(`no ${selfSessionFile(c)}: register the cafe agent with Self on ${c} first`);
  const privateKey = json(p).secrets?.agentPrivateKey as Hex | undefined;
  if (!privateKey) throw new Error("cafe Self session has no agent key");
  return privateKey;
}
function selfAgentFor(): SelfAgent {
  return new SelfAgent({ privateKey: selfKey(), network: selfChain() === "celo" ? "mainnet" : "testnet" });
}

function altanaSession(name: ChainName) {
  const p = new URL(".agent/cafe-agent.altana-session.json", ROOT);
  if (!existsSync(p)) throw new Error("no .agent/cafe-agent.altana-session.json: run `pnpm --filter @faceprint/chain grant:session -- --send`");
  const stored = json(p) as { chain: string; session: StoredSession };
  if (stored.chain !== name) throw new Error(`stored Altana session is for ${stored.chain}`);
  const k = process.env.CAFE_AGENT_SESSION_KEY;
  if (!k || !/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error("CAFE_AGENT_SESSION_KEY missing");
  if (stored.session.expiry * 1000 < Date.now()) throw new Error("Altana session expired: grant a new one");
  return sessionFromStored(stored.session, k as Hex);
}

export async function render(a: RenderArgs): Promise<RenderResult> {
  const name = loadAgentEnv();
  const d = deployments(name);
  const log = (...m: unknown[]) => { if (!a.quiet) console.log(...m); };
  const body = JSON.stringify({ licenceId: Number(a.licence), format: a.format, prompt: a.prompt });
  const endpoint = new URL("/render", a.url).toString();
  const self = a.as === "cafe" ? selfAgentFor() : undefined;
  const erc8004Id = d.agents?.[a.as === "cafe" ? "cafe-agent" : "anon-bot"]?.erc8004AgentId as string | number | undefined;

  const post = async (extra: Record<string, string> = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json", ...extra };
    if (erc8004Id !== undefined) headers["x-faceprint-agent-id"] = String(erc8004Id);
    if (self) Object.assign(headers, await self.signRequest("POST", endpoint, body)); // fresh signature per request
    return fetch(endpoint, { method: "POST", headers, body });
  };
  const done = async (res: Response, step: RenderResult["step"], payTx?: Hex): Promise<RenderResult> => {
    const out = await res.json().catch(() => ({}));
    if (res.ok && a.out && out.image) writeFileSync(a.out, Buffer.from(out.image.base64, "base64"));
    const pr = res.headers.get("PAYMENT-RESPONSE");
    if (pr) out.paymentResponse = decodePaymentResponseHeader(pr);
    return { status: res.status, body: out, step, payTx };
  };

  log(`→ ${a.as} POST ${endpoint} licence #${a.licence} ${a.format}${self ? ` (Self agent ${self.address} on ${selfChain()})` : " (no Self)"}`);
  const first = await post();
  if (first.status !== 402) return { ...(await done(first, "request")), paymentRequiredIssued: first.headers.has("PAYMENT-REQUIRED") };

  const required = decodePaymentRequiredHeader(first.headers.get("PAYMENT-REQUIRED")!) as PaymentRequired;
  if (a.pay === "exact") {
    // standard x402 v2 "exact": an EIP-3009 USDC authorization signed by a plain wallet (the agent's
    // Self key on this chain); the facilitator settles it, then the service pays the creator.
    const exact = required.accepts.find((x) => x.scheme === "exact") as PaymentRequirements | undefined;
    if (!exact) return { status: 402, step: "request", body: { error: "no_exact_offer", accepts: required.accepts.map((x) => x.scheme) } };
    const signer = privateKeyToAccount(selfKey());
    const client = new x402Client((_v, reqs) => reqs.find((r) => r.scheme === "exact") ?? reqs[0]!);
    registerExactEvmScheme(client, { signer, networks: [exact.network] });
    // echo the service's builder code (a) and attach ours (s) so a facilitator that supports
    // ERC-8021 builder codes can tag the settlement tx
    const code = process.env.ATTRIBUTION_CODE;
    if (code) client.registerExtension(new BuilderCodeClientExtension(code));
    const payload = await client.createPaymentPayload({ ...required, accepts: [exact] });
    log(`← 402: exact ${exact.amount} atomic ${exact.asset} to ${exact.payTo}; signed EIP-3009 authorization from ${signer.address}`);
    return done(await post({ "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payload) }), "retry");
  }
  const escrow = required.accepts.find((x) => x.scheme === ESCROW_SCHEME) as PaymentRequirements | undefined;
  if (!escrow) return { status: 402, step: "request", body: { error: "no_escrow_offer", accepts: required.accepts.map((x) => x.scheme) } };
  const { jobId, licenceId, format, registry, expiresAt } = escrow.extra as { jobId: Hex; licenceId: string; format: number; registry: Address; expiresAt: number };
  if (registry.toLowerCase() !== String(d.registry.address).toLowerCase()) throw new Error(`402 names registry ${registry}, expected ${d.registry.address}`);
  const amount = BigInt(escrow.amount);
  log(`← 402: escrow job ${jobId.slice(0, 10)}… ${amount} atomic ${escrow.asset} by ${new Date(expiresAt * 1000).toISOString()}`);

  // pay from the account's Altana wallet with the agent's session key (allowlist + daily cap enforced on-chain)
  const session = altanaSession(name);
  const calls = [
    { to: escrow.asset as Address, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [registry, amount] }) },
    { to: registry, data: encodeFunctionData({ abi: faceprintRegistryAbi, functionName: "pay", args: [BigInt(licenceId), jobId, amount, format] }) },
  ];
  let payTx: Hex | undefined;
  try {
    const x = await executeAsSession(altanaClient(name), session, calls);
    payTx = x.transactionHash as Hex | undefined;
    if (x.status !== "CONFIRMED" || !payTx) return { status: 0, step: "pay", body: { error: "pay_not_confirmed", status: x.status }, payTx };
  } catch (e) {
    const err = altanaErrorOf(e);
    return { status: 0, step: "pay", body: { error: "pay_blocked", code: err?.code, statement: err?.statement ?? (e as Error).message.slice(0, 300) } };
  }
  log(`  paid from Altana wallet ${session.walletAddress}: ${payTx}`);

  const header = encodePaymentSignatureHeader({ x402Version: 2, accepted: escrow, payload: { jobId, txHash: payTx } } as PaymentPayload);
  return done(await post({ "PAYMENT-SIGNATURE": header }), "retry", payTx);
}

function parseArgs(argv: string[]): RenderArgs {
  const get = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : argv.find((x) => x.startsWith(`--${k}=`))?.slice(k.length + 3); };
  const as = get("as");
  if (as !== "cafe" && as !== "anon") throw new Error("--as cafe|anon");
  const licence = get("licence"), format = get("format") ?? "9:16", prompt = get("prompt");
  if (!licence || !prompt) throw new Error('usage: render --as cafe|anon --licence N --format 9:16 --prompt "…" [--url] [--out]');
  const pay = get("pay") ?? "escrow";
  if (pay !== "escrow" && pay !== "exact") throw new Error("--pay escrow|exact");
  return { as, licence, format, prompt, pay, url: get("url") ?? process.env.FACEPRINT_SERVICE_URL ?? "http://localhost:8402", out: get("out") };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2).filter((x) => x !== "--");
  if (argv[0] !== "render") { console.error("usage: render --as cafe|anon …"); process.exit(2); }
  const r = await render(parseArgs(argv.slice(1)));
  const { image, ...rest } = r.body ?? {};
  console.log(JSON.stringify({ status: r.status, step: r.step, payTx: r.payTx, ...rest, image: image ? `${image.mime}, ${image.base64.length} b64 chars` : undefined }, null, 2));
  process.exit(r.status === 200 ? 0 : 1);
}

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
import { SelfAgent } from "@selfxyz/agent-sdk";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { chainName, type ChainName } from "@faceprint/chain";
import { sessionFromStored, type StoredSession } from "@faceprint/chain/altana";
import { runRender, type CoreResult, type Payment } from "./core.js";

const ROOT = new URL("../../", import.meta.url);
export { ESCROW_SCHEME } from "./core.js";

export type RenderArgs = {
  as: "cafe" | "anon"; licence: string; format: string; prompt: string; url: string; out?: string; quiet?: boolean;
  /** escrow (default): Altana session pays FaceprintRegistry.pay. exact: standard x402 from a plain wallet (the agent's Self key). */
  pay?: "escrow" | "exact";
};
export type RenderResult = CoreResult;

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
  const endpoint = new URL("/render", a.url).toString();
  const self = a.as === "cafe" ? selfAgentFor() : undefined;
  const erc8004AgentId = d.agents?.[a.as === "cafe" ? "cafe-agent" : "anon-bot"]?.erc8004AgentId as string | number | undefined;
  // the anon bot has no Self ID and is refused before any 402, so it never pays
  const pay: Payment = a.as === "anon"
    ? { kind: "none" }
    : a.pay === "exact"
      ? { kind: "exact", account: privateKeyToAccount(selfKey()), attributionCode: process.env.ATTRIBUTION_CODE }
      : { kind: "escrow", chain: name, registry: d.registry.address, session: altanaSession(name) };
  log(`→ ${a.as} POST ${endpoint} licence #${a.licence} ${a.format}${self ? ` (Self agent ${self.address} on ${selfChain()})` : " (no Self)"}`);
  const r = await runRender({
    endpoint, licenceId: a.licence, format: a.format, prompt: a.prompt, self, erc8004AgentId, pay,
    onStep: (s) => log(`  ${s.state === "fail" ? "✗" : s.state === "ok" ? "✓" : "…"} ${s.step}: ${s.detail}`),
  });
  if (r.status === 200 && a.out && r.body?.image) writeFileSync(a.out, Buffer.from(r.body.image.base64, "base64"));
  return r;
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

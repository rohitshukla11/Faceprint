/**
 * Brand agent CLI.
 *   pnpm --filter @faceprint/agent render -- --as brand --licence 2 --format 9:16 --prompt "…" [--media video] [--url http://localhost:8402] [--out out.svg|out.mp4]
 *
 * --as brand: signs every request with its Self Agent ID key. Self lives on SELF_CHAIN
 *   (default celo mainnet: real documents) even when payments run on Sepolia:
 *   .self/brand-agent.mainnet.session.json (mainnet) or .self/brand-agent.session.json (testnet),
 *   names its ERC-8004 identity (deployments: brand-agent), and on 402 pays the
 *   faceprint-escrow job from the account's Altana wallet with its session key
 *   (BRAND_AGENT_SESSION_KEY + .agent/brand-agent.altana-session.json from grant:session):
 *   approve + FaceprintRegistry.pay in one tagged intent, then retries with the tx hash.
 * --self-agent <name>: sign with .self/<name>[.mainnet].session.json instead of brand-agent
 *   (e.g. brand-agent-b: a second agent of the same human, which shares the per-human quota).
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

/** The demo brand: a local running club. Its default ad brief (9:16 image; a video animates this frame). */
export const DEMO_BRAND = "a local running club";
export const DEMO_IMAGE_PROMPT = "9:16 ad: the creator running along a riverside path at sunrise, motion, bright morning light, tagline 'Run your city'";
/** The demo licence's do-not list: no alcohol, no medical or performance claims, no politics. */
export const DEMO_DO_NOT_LIST = {
  categories: ["alcohol", "claims", "politics"] as ("alcohol" | "claims" | "politics")[],
  keywords: ["injury-proof", "performance-enhancing"],
  video: { allowed: true, multiplier: 3 },
};
/** The video brief: animates the image above (runner in motion, 4 s). */
export const DEMO_VIDEO_PROMPT = `${DEMO_IMAGE_PROMPT}. Video: the runner keeps running toward the camera along the river, steady stride, 4 seconds`;

export type RenderArgs = {
  as: "brand" | "anon"; licence: string; format: string; prompt: string; url: string; out?: string; quiet?: boolean;
  /** video: 4 s 9:16 clip from the licensed image (price × the licence's video multiplier) */
  media?: "image" | "video";
  /** escrow (default): Altana session pays FaceprintRegistry.pay. exact: standard x402 from a plain wallet (the agent's Self key). */
  pay?: "escrow" | "exact" | "quote";
  /** which Self session signs (default brand-agent) */
  selfAgent?: string;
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
export const selfSessionFile = (c: ChainName = selfChain(), agent = "brand-agent") => {
  if (!/^[a-z0-9-]+$/.test(agent)) throw new Error("--self-agent: lowercase letters, digits and dashes only");
  return `.self/${agent}${c === "celo" ? ".mainnet" : ""}.session.json`;
};

function selfKey(agent?: string): Hex {
  const c = selfChain();
  const p = new URL(selfSessionFile(c, agent), ROOT);
  if (!existsSync(p)) throw new Error(`no ${selfSessionFile(c, agent)}: register the agent with Self on ${c} first`);
  const privateKey = json(p).secrets?.agentPrivateKey as Hex | undefined;
  if (!privateKey) throw new Error("brand agent Self session has no agent key");
  return privateKey;
}
function selfAgentFor(agent?: string): SelfAgent {
  return new SelfAgent({ privateKey: selfKey(agent), network: selfChain() === "celo" ? "mainnet" : "testnet" });
}

function altanaSession(name: ChainName) {
  // mainnet keeps its own file, so a mainnet grant never replaces the Sepolia session
  const f = `.agent/brand-agent.altana-session${name === "celo" ? ".celo" : ""}.json`;
  const p = new URL(f, ROOT);
  if (!existsSync(p)) throw new Error(`no ${f}: run \`pnpm --filter @faceprint/chain grant:session -- --send\``);
  const stored = json(p) as { chain: string; session: StoredSession };
  if (stored.chain !== name) throw new Error(`stored Altana session is for ${stored.chain}`);
  const k = process.env.BRAND_AGENT_SESSION_KEY;
  if (!k || !/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error("BRAND_AGENT_SESSION_KEY missing");
  if (stored.session.expiry * 1000 < Date.now()) throw new Error("Altana session expired: grant a new one");
  return sessionFromStored(stored.session, k as Hex);
}

export async function render(a: RenderArgs): Promise<RenderResult> {
  const name = loadAgentEnv();
  const d = deployments(name);
  const log = (...m: unknown[]) => { if (!a.quiet) console.log(...m); };
  // keep any path prefix (the hosted service lives at <site>/api): never new URL("/render", url)
  const endpoint = `${a.url.replace(/\/+$/, "")}/render`;
  const self = a.as === "brand" ? selfAgentFor(a.selfAgent) : undefined;
  // the ERC-8004 identity in deployments belongs to brand-agent; another Self agent sends none
  const erc8004AgentId = a.selfAgent && a.selfAgent !== "brand-agent" ? undefined
    : d.agents?.[a.as === "brand" ? "brand-agent" : "anon-bot"]?.erc8004AgentId as string | number | undefined;
  // the anon bot has no Self ID and is refused before any 402, so it never pays
  // --pay quote: a signed brand request that stops at the 402 (nothing is paid)
  const pay: Payment = a.as === "anon" || a.pay === "quote"
    ? { kind: "none" }
    : a.pay === "exact"
      ? { kind: "exact", account: privateKeyToAccount(selfKey(a.selfAgent)), attributionCode: process.env.ATTRIBUTION_CODE }
      : { kind: "escrow", chain: name, registry: d.registry.address, session: altanaSession(name) };
  log(`→ ${a.as} POST ${endpoint} licence #${a.licence} ${a.format}${self ? ` (Self agent ${self.address} on ${selfChain()})` : " (no Self)"}`);
  const r = await runRender({
    endpoint, licenceId: a.licence, format: a.format, prompt: a.prompt, media: a.media, self, erc8004AgentId, pay,
    onStep: (s) => log(`  ${s.state === "fail" ? "✗" : s.state === "ok" ? "✓" : "…"} ${s.step}: ${s.detail}`),
  });
  if (r.status === 200 && a.out && r.body?.video?.url) {
    const v = await fetch(r.body.video.url);
    if (!v.ok) throw new Error(`video download failed: HTTP ${v.status}`);
    writeFileSync(a.out, Buffer.from(await v.arrayBuffer()));
    // the licensed image the clip starts from, next to it
    const ext = ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg" } as Record<string, string>)[r.body.image?.mime] ?? "bin";
    if (r.body.image) writeFileSync(a.out.replace(/\.mp4$/, "") + `.first-frame.${ext}`, Buffer.from(r.body.image.base64, "base64"));
  } else if (r.status === 200 && a.out && r.body?.image) writeFileSync(a.out, Buffer.from(r.body.image.base64, "base64"));
  return r;
}

function parseArgs(argv: string[]): RenderArgs {
  const get = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : argv.find((x) => x.startsWith(`--${k}=`))?.slice(k.length + 3); };
  const raw = get("as");
  const as = raw === "cafe" ? "brand" : raw; // old name, still accepted
  if (as !== "brand" && as !== "anon") throw new Error("--as brand|anon");
  const licence = get("licence"), format = get("format") ?? "9:16", prompt = get("prompt");
  if (!licence || !prompt) throw new Error('usage: render --as brand|anon --licence N --format 9:16 --prompt "…" [--media image|video] [--url] [--out]');
  const media = get("media") ?? "image";
  if (media !== "image" && media !== "video") throw new Error("--media image|video");
  const pay = get("pay") ?? "escrow";
  if (pay !== "escrow" && pay !== "exact" && pay !== "quote") throw new Error("--pay escrow|exact|quote");
  return { as, licence, format, prompt, pay, media, url: get("url") ?? process.env.FACEPRINT_SERVICE_URL ?? "http://localhost:8402", out: get("out"), selfAgent: get("self-agent") };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2).filter((x) => x !== "--");
  if (argv[0] !== "render") { console.error("usage: render --as brand|anon …"); process.exit(2); }
  const r = await render(parseArgs(argv.slice(1)));
  const { image, ...rest } = r.body ?? {};
  console.log(JSON.stringify({ status: r.status, step: r.step, payTx: r.payTx, ...rest, image: image ? `${image.mime}, ${image.base64.length} b64 chars` : undefined }, null, 2));
  process.exit(r.status === 200 ? 0 : 1);
}

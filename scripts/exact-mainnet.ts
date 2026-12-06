/**
 * Celo mainnet, Self track: one real image paid with standard x402 "exact" in USDT.
 * The brand agent (Self agent #269) pays from its Self key; the Celo facilitator settles the
 * payment to the service (x402 PayTo, ERC-8004 #10302); the service pays the creator with a
 * tagged FaceprintRegistry.settleDirect and the receipt is public on the Verify page.
 *
 * Plan only by default. Each step runs once and is recorded in deployments/mainnet.json
 * (exactRender); a recorded step is never sent again.
 *
 *   pnpm exact:mainnet                                                  # plan (dry run, no sends)
 *   FACEPRINT_MAINNET=confirm pnpm exact:mainnet -- --step=fund --send    # 0.02 USDT: your account → agent #269's Self key
 *   FACEPRINT_MAINNET=confirm pnpm exact:mainnet -- --step=photo --send   # your photo, consent signed by your wallet (no tx)
 *   FACEPRINT_MAINNET=confirm pnpm exact:mainnet -- --step=render --send  # one real image, paid exact; prints receipt + tag checks
 *   … --run=live --url=https://faceprint.onrender.com/api --step=…          # the same steps against the hosted service,
 *                                                                          # recorded under exactRender.runs.live (each once)
 *
 * The licence comes first: `licence -- register --own-face …` (see docs/MAINNET-RUNBOOK.md).
 * Needs the mainnet service running (FACEPRINT_CHAIN=celo, RENDER_REAL=1) at --url (default :8404).
 * Never prints keys.
 */
import { readFileSync } from "node:fs";
import { erc20Abi, formatEther, formatUnits, type Address, type Hash } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { DEMO_IMAGE_PROMPT, render } from "../agent/src/cli.js";
import { publicClientFor, walletFromEnv } from "../packages/chain/src/chains.js";
import { consentMessage, mediaHash } from "../packages/chain/src/consent.js";
import { NETWORKS } from "../packages/chain/src/networks.js";
import { verifyTagged, writeTagged } from "../packages/chain/src/tagged.js";
import { ROOT, addressOf, confirmTagged, loadEnv, loadUserKey, readDeployments, txUrl, writeDeployments } from "../packages/chain/scripts/lib.js";

process.env.FACEPRINT_CHAIN = "celo";
const name = loadEnv();
loadUserKey();
const arg = (k: string, d?: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const url = arg("url", "http://localhost:8404")!.replace(/\/+$/, "");
const at = (path: string) => `${url}${path}`; // keeps a path prefix such as <site>/api
const step = arg("step");
const send = process.argv.includes("--send");
const PRICE = 20_000n; // 0.02 USDT, the licence price
// --usdt=0.06 funds a video instead (licence #1: price × 3); capped at 0.06
const FUND = BigInt(Math.round(Number(arg("usdt", "0.02")) * 1e6));
if (FUND <= 0n || FUND > 60_000n) throw new Error("--usdt must be > 0 and ≤ 0.06");
const FACE = "web/public/creators/rohit.jpg"; // the account holder's own photo, with consent

const pub = publicClientFor(name);
const net = NETWORKS[name];
const usdt = net.token.address;
const d = readDeployments(name);
const registry = d.registry.address as Address;
const service = d.agents["faceprint-service"].owner as Address;
const user = addressOf("USER_PRIVATE_KEY");
const selfSession = JSON.parse(readFileSync(new URL(".self/brand-agent.mainnet.session.json", ROOT), "utf8"));
const agentKey = privateKeyToAccount(selfSession.secrets.agentPrivateKey).address;
const licence = [...(d.licences ?? [])].reverse().find((l: any) => l.creator === user && l.synthetic === false);
const run = arg("run");
if (run && !/^[a-z0-9-]+$/.test(run)) throw new Error("--run=<label>");
const top: Record<string, any> = (d.exactRender ??= {});
const rec: Record<string, any> = run ? ((top.runs ??= {})[run] ??= { url }) : top;
const save = () => writeDeployments(name, d);
const bal = (a: Address) => pub.readContract({ address: usdt, abi: erc20Abi, functionName: "balanceOf", args: [a] });

async function health() {
  try { return (await (await fetch(at("/health"))).json()) as { chain: string; renderer: string; registry: string }; } catch { return undefined; }
}

if (!step) {
  const [uCelo, uUsdt, aUsdt, sCelo, allowance, h, fees] = await Promise.all([
    pub.getBalance({ address: user }), bal(user), bal(agentKey), pub.getBalance({ address: service }),
    pub.readContract({ address: usdt, abi: erc20Abi, functionName: "allowance", args: [service, registry] }), health(), pub.estimateFeesPerGas(),
  ]);
  const supported = (await (await fetch("https://api.x402.celo.org/supported")).json()) as { kinds: any[] };
  const kind = supported.kinds.find((k) => k.network === `eip155:${net.chainId}` && k.scheme === "exact" && k.x402Version === 2);
  const usdtOk = !!kind?.extra?.supportedAssets?.some((a: any) => a.asset.toLowerCase() === usdt.toLowerCase());
  const gas = (g: bigint) => formatEther(g * fees.maxFeePerGas!);
  console.log(JSON.stringify({
    facilitator: { url: "https://api.x402.celo.org", exactV2Celo: !!kind, usdtEip3009: usdtOk, apiKey: process.env.X402_FACILITATOR_API_KEY ? "set (.env)" : "MISSING" },
    licence: licence ? { id: licence.id, price: formatUnits(BigInt(licence.priceAtomic), 6) + " USDT", tx: licence.tx } : "none yet: register it first (licence -- register --own-face …)",
    yourAccount: { address: user, celo: formatEther(uCelo), usdt: formatUnits(uUsdt, 6) },
    agent269SelfKey: { address: agentKey, usdt: formatUnits(aUsdt, 6), needs: "0.02", gasless: "the facilitator pays gas for EIP-3009" },
    service: { address: service, celo: formatEther(sCelo), registryAllowance: allowance > 0n ? "set" : "missing: the first mainnet start sends one approve", running: h ? `${h.chain}, renderer ${h.renderer}` : `not running at ${url}` },
    estimates: {
      licenceRegister: "≈0.079 CELO at max fee (your account)",
      usdtTransfer: `≈${gas(60_000n)} CELO (your account)`,
      serviceApprove: allowance > 0n ? "0" : `≈${gas(60_000n)} CELO (service)`,
      settleDirect: `≈${gas(250_000n)} CELO at max fee (service)`,
      gemini: "1 image ≈ $0.04 (capped: 20 images, $1 a day)",
      usdtSpent: "0.02 USDT, agent → service → you (the creator)",
    },
    done: rec,
  }, null, 2));
  console.log("Dry run. Steps: licence register, then --step=fund, --step=photo, --step=render, each with FACEPRINT_MAINNET=confirm … --send.");
  process.exit(0);
}

if (!send) throw new Error("add --send (with FACEPRINT_MAINNET=confirm) to run a step");
if (process.env.FACEPRINT_MAINNET !== "confirm") throw new Error("mainnet step without FACEPRINT_MAINNET=confirm");
if (!licence) throw new Error("no own-face mainnet licence in deployments/mainnet.json: register it first");
if (rec[step]) throw new Error(`step ${step} already done (${JSON.stringify(rec[step])}); never re-run a send`);

if (step === "fund") {
  if ((await bal(agentKey)) >= FUND) throw new Error(`agent #269's Self key already holds ≥ ${formatUnits(FUND, 6)} USDT`);
  const hash = await writeTagged(walletFromEnv("USER_PRIVATE_KEY", name), { address: usdt, abi: erc20Abi, functionName: "transfer", args: [agentKey, FUND] });
  rec.fund = { tx: hash, to: agentKey, usdt: formatUnits(FUND, 6) }; save();
  await confirmTagged(name, hash);
  console.log(`funded agent #269's Self key: ${txUrl(name, hash)}`);
} else if (step === "photo") {
  const h = await health();
  if (h?.chain !== "celo") throw new Error(`mainnet service not running at ${url}`);
  const bytes = readFileSync(new URL(FACE, ROOT));
  const { terms } = (await (await fetch(at(`/licences/${licence.id}/terms`))).json()) as { terms: string };
  const timestamp = Math.floor(Date.now() / 1000);
  const message = consentMessage({ licenceId: BigInt(licence.id), terms, imageHashes: [mediaHash(bytes)], timestamp, chainId: net.chainId });
  const signature = await privateKeyToAccount(process.env.USER_PRIVATE_KEY as `0x${string}`).signMessage({ message });
  const r = await fetch(at(`/media/${licence.id}`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ images: [{ mime: "image/jpeg", base64: bytes.toString("base64") }], timestamp, signature }) });
  if (!r.ok) throw new Error(`upload: ${r.status} ${await r.text()}`);
  rec.photo = { licenceId: licence.id, at: new Date().toISOString() }; save();
  console.log(`reference photo stored for licence #${licence.id}, consent signed by ${user}`);
} else if (step === "render") {
  const h = await health();
  if (h?.chain !== "celo" || h.renderer === "mock") throw new Error(`need the mainnet service with RENDER_REAL=1 at ${url} (got ${JSON.stringify(h)})`);
  rec.render = { startedAt: new Date().toISOString() }; save(); // recorded before paying: never re-run
  const r = await render({ as: "brand", pay: "exact", licence: String(licence.id), format: "9:16", prompt: DEMO_IMAGE_PROMPT, url, quiet: false });
  const receipt = r.body?.receipt;
  rec.render = { ...rec.render, status: r.status, ...(receipt ? { receipt } : { body: r.body }) }; save();
  if (r.status !== 200 || !receipt) throw new Error(`render: ${r.status} ${JSON.stringify(r.body)}`);
  const settle = await verifyTagged(pub, receipt.txHash as Hash);
  const pay = await pub.getTransactionReceipt({ hash: receipt.paymentTx as Hash });
  rec.render.checks = { settleDirectTagged: settle.ours, facilitatorPayment: pay.status }; save();
  console.log(JSON.stringify({
    facilitatorPayment: { tx: txUrl(name, receipt.paymentTx), status: pay.status, note: "the facilitator does not tag its tx; x402 is counted by payments to the PayTo" },
    settleDirect: { tx: txUrl(name, receipt.txHash), tagged: settle.ours },
    renderHash: receipt.renderHash, verify: `/verify?q=${receipt.renderHash}`,
  }, null, 2));
} else throw new Error("--step=fund|photo|render");

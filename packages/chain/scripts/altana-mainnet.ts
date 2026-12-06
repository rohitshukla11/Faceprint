/**
 * Celo mainnet, Altana track: fund the account's Altana wallet, then (after grant:session and the renders)
 * revoke the brand agent's session. Plan only by default; each send is recorded in
 * deployments/mainnet.json → altana and never sent twice. The user's key is read as in fund-mainnet.ts.
 *
 *   FACEPRINT_CHAIN=celo pnpm --filter @faceprint/chain altana:mainnet                         # balances + plan
 *   FACEPRINT_CHAIN=celo FACEPRINT_MAINNET=confirm … altana:mainnet -- --step=fund --celo=15 --send   # CELO + 0.04 USDT, tagged
 *   FACEPRINT_CHAIN=celo … altana:mainnet -- --step=revoke                                     # quote the revoke
 *   FACEPRINT_CHAIN=celo FACEPRINT_MAINNET=confirm … altana:mainnet -- --step=revoke --send     # one admin intent
 * Never prints keys.
 */
import { readFileSync } from "node:fs";
import { erc20Abi, formatEther, formatUnits, parseEther, type Address, type Hex } from "viem";
import { altanaClient, createAltanaWallet, revokeAltanaSession, sessionFromStored, signerFromPrivateKey, spendInfosAbi, type StoredSession } from "../src/altana.js";
import { publicClientFor, walletFromEnv } from "../src/chains.js";
import { NETWORKS } from "../src/networks.js";
import { sendTagged, verifyTagged, writeTagged } from "../src/tagged.js";
import { ROOT, addressOf, confirmTagged, key, loadEnv, loadUserKey, readDeployments, txUrl, writeDeployments } from "./lib.js";

const name = loadEnv();
if (name !== "celo") throw new Error("altana-mainnet.ts is for Celo mainnet (FACEPRINT_CHAIN=celo)");
loadUserKey();
const arg = (k: string, d?: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const step = arg("step");
const send = process.argv.includes("--send");
const USDT_FUND = 40_000n; // 0.04 USDT

const pub = publicClientFor(name);
const token = NETWORKS[name].token.address;
const d = readDeployments(name);
const rec: Record<string, any> = (d.altana ??= {});
const save = () => writeDeployments(name, d);
const user = addressOf("USER_PRIVATE_KEY");
const walletAddr = addressOf("BRAND_ALTANA_ADMIN_KEY");
const bal = async (a: Address) => ({ celo: formatEther(await pub.getBalance({ address: a })), usdt: formatUnits(await pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [a] }), 6) });
const sessionFile = new URL(".agent/brand-agent.altana-session.celo.json", ROOT);
const stored = (() => { try { return JSON.parse(readFileSync(sessionFile, "utf8")) as { grantTx?: Hex; session: StoredSession }; } catch { return undefined; } })();

if (send && process.env.FACEPRINT_MAINNET !== "confirm") throw new Error("mainnet send without FACEPRINT_MAINNET=confirm");

if (!step) {
  console.log(JSON.stringify({ user: { address: user, ...(await bal(user)) }, altanaWallet: { address: walletAddr, ...(await bal(walletAddr)) }, session: stored ? { grantTx: stored.grantTx, expiry: new Date(stored.session.expiry * 1000).toISOString() } : "not granted", done: rec }, null, 2));
  process.exit(0);
}

if (step === "fund") {
  const celo = parseEther(arg("celo") ?? (() => { throw new Error("--celo=<amount> required"); })());
  if (celo > parseEther("15.05")) throw new Error("refusing to send more than 15.05 CELO (the confirmed plan)");
  const fees = await pub.estimateFeesPerGas();
  const gas = 21_000n * 3n + 60_000n; // value transfer (with data suffix) + USDT transfer, generous
  console.log(JSON.stringify({ from: user, to: walletAddr, celo: formatEther(celo), usdt: formatUnits(USDT_FUND, 6), gasCeloAtMaxFee: formatEther(gas * fees.maxFeePerGas!), before: { user: await bal(user), wallet: await bal(walletAddr) }, done: { celo: rec.fundCelo, usdt: rec.fundUsdt } }, null, 2));
  if (!send) { console.log("Plan only. Add --send."); process.exit(0); }
  const w = walletFromEnv("USER_PRIVATE_KEY", name);
  if (!rec.fundCelo) {
    const h = await sendTagged(w, { to: walletAddr, value: celo });
    rec.fundCelo = { tx: h, celo: formatEther(celo) }; save();
    await confirmTagged(name, h);
    console.log(`CELO → Altana wallet: ${txUrl(name, h)}`);
  }
  if (!rec.fundUsdt) {
    const h = await writeTagged(w, { address: token, abi: erc20Abi, functionName: "transfer", args: [walletAddr, USDT_FUND] });
    rec.fundUsdt = { tx: h, usdt: formatUnits(USDT_FUND, 6) }; save();
    await confirmTagged(name, h);
    console.log(`USDT → Altana wallet: ${txUrl(name, h)}`);
  }
  console.log(JSON.stringify({ after: { user: await bal(user), wallet: await bal(walletAddr) } }));
} else if (step === "revoke") {
  if (!stored) throw new Error("no mainnet session to revoke");
  if (rec.revoke) throw new Error(`already revoked: ${JSON.stringify(rec.revoke)}`);
  const client = altanaClient(name);
  const adminKey = key("BRAND_ALTANA_ADMIN_KEY");
  const wallet = await createAltanaWallet(client, adminKey);
  const session = sessionFromStored(stored.session, key("BRAND_AGENT_SESSION_KEY"));
  const q = await client.quoteRevokeSession({ wallet, signer: signerFromPrivateKey(adminKey), session } as never);
  console.log(JSON.stringify({ wallet: walletAddr, ...(await bal(walletAddr)), quote: (q as any).lines?.map((l: any) => ({ kind: l.kind, fee: l.fee !== undefined ? formatEther(l.fee) : undefined, needed: formatEther(l.needed), reason: l.reason })) }, null, 2));
  if (!send) { console.log("Quote only. Add --send."); process.exit(0); }
  rec.revoke = { startedAt: new Date().toISOString() }; save();
  const r: any = await revokeAltanaSession(client, { wallet, adminKey, session });
  const hash = r.transactionHash as Hex | undefined;
  const tag = hash ? await verifyTagged(pub, hash) : undefined;
  rec.revoke = { ...rec.revoke, status: r.status, tx: hash, tagDecoded: tag?.decoded?.codes ?? null }; save();
  console.log(JSON.stringify({ status: r.status, tx: hash ? txUrl(name, hash) : null, tags: tag?.decoded?.codes ?? "none", wallet: await bal(walletAddr) }, null, 2));
} else if (step === "spend") {
  if (!stored) throw new Error("no session");
  const keyHash = (stored.session as any).keyHash ?? undefined;
  console.log(JSON.stringify({ wallet: walletAddr, ...(await bal(walletAddr)), keyHash, note: keyHash ? undefined : "no keyHash stored; read spendInfos with the session's key hash" }, null, 2));
  if (keyHash) console.log(await pub.readContract({ address: walletAddr, abi: spendInfosAbi, functionName: "spendInfos", args: [keyHash] }));
} else throw new Error("--step=fund|revoke|spend");

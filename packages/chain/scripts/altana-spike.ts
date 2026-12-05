/**
 * Altana go/no-go spike (Celo Sepolia only). Proves the session-key limits are
 * enforced by the account contract for the escrow path (approve + pay):
 *   1. approve + pay within cap        → succeeds, tag verified
 *   2. pay that would exceed the cap   → blocked
 *   3. non-allowlisted call            → blocked (wrong selector; wrong contract)
 *   4. revokeSession (one tx)          → next pay blocked
 * Run twice: session B with register:false first (cheapest path for a fresh
 * wallet), then session A with register:true. Plus: KeyStore registration
 * cost, relay fee per intent, do fees count against the cap (a pay with
 * feeToken = USDC), and an end-to-end settle.
 *
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain altana:spike            # plan + quotes
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain altana:spike -- --send  # run it
 * Evidence → deployments/altana-spike-sepolia.json (no secrets).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { encodeFunctionData, erc20Abi, formatEther, formatUnits, keccak256, toHex, type Address, type Hash, type Hex } from "viem";
import { publicClientFor, walletFromEnv } from "../src/chains.js";
import { identityRegistryAbi } from "../src/erc8004.js";
import { NETWORKS } from "../src/networks.js";
import { FORMAT, faceprintRegistryAbi } from "../src/registry.js";
import { writeTagged, verifyTagged } from "../src/tagged.js";
import {
  altanaClient, altanaErrorOf, approvedSignatureCheckers, createAltanaWallet, executeAsSession,
  faceprintSessionPermissions, grantFaceprintSession, quoteAsSession, quoteFaceprintGrant,
  revokeAltanaSession, spendInfosAbi, NATIVE_TOKEN,
} from "../src/altana.js";
import { addressOf, confirmTagged, key, loadEnv, readDeployments, ROOT, txUrl } from "./lib.js";

const name = loadEnv();
if (name !== "celoSepolia") throw new Error("the spike runs on Celo Sepolia only");
const send = process.argv.includes("--send");
const net = NETWORKS[name];
const pub = publicClientFor(name);
const d = readDeployments(name);
const registry: Address = d.registry?.address ?? (() => { throw new Error("deploy the registry first"); })();
const USDC = net.token.address;
const PRICE = 20_000n; // 0.02 USDC
const CAP = 50_000n; // 0.05 USDC per period
const PERIOD = "day" as const; // UTC day: avoids an hour boundary resetting the cap mid-test
const F11 = FORMAT["1:1"];

const evidenceFile = new URL("deployments/altana-spike-sepolia.json", ROOT);
const ev: Record<string, any> = existsSync(evidenceFile) ? JSON.parse(readFileSync(evidenceFile, "utf8")) : {};
const save = () => writeFileSync(evidenceFile, JSON.stringify(ev, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
const usdc = (a: bigint) => `${formatUnits(a, 6)} USDC`;
const celoBal = (a: Address) => pub.getBalance({ address: a });
const usdcBal = (a: Address) => pub.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [a] });

function errInfo(e: unknown) {
  const a = altanaErrorOf(e);
  const msg = (e as Error)?.message ?? String(e);
  return { code: a?.code, statement: a?.statement, relayMessage: a?.relayMessage, detail: a?.detail, message: msg.slice(0, 1500) };
}

// --------------------------------------------------------------- licence
async function ensureLicence(): Promise<bigint> {
  if (ev.licence?.id) return BigInt(ev.licence.id);
  const creator = walletFromEnv("SYNTHETIC_CREATOR_KEY", name);
  const dnl = "Synthetic test persona. Do not use for: politics, alcohol, gambling, minors.";
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 7 * 24 * 3600);
  const hash = await writeTagged(creator, {
    address: registry, abi: faceprintRegistryAbi, functionName: "registerLicence",
    args: [USDC, PRICE, 10, 7, keccak256(toHex(dnl)), "data:text/plain,synthetic-do-not-list", expiry],
  });
  await confirmTagged(name, hash);
  const id = await pub.readContract({ address: registry, abi: faceprintRegistryAbi, functionName: "licenceCount" });
  ev.licence = { id, creator: creator.account.address, price: PRICE, cap: 10, formats: 7, expiry, tx: hash, synthetic: true };
  save();
  return id;
}

const payCalls = (licenceId: bigint, jobId: Hex, amount: bigint) => [
  { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [registry, amount] }) },
  { to: registry, data: encodeFunctionData({ abi: faceprintRegistryAbi, functionName: "pay", args: [licenceId, jobId, amount, F11] }) },
];
const job = (label: string) => keccak256(toHex(`faceprint-spike:${label}:${Date.now()}`));

// ------------------------------------------------------------------ main
const adminKey = key("CAFE_ALTANA_ADMIN_KEY");
const sessionKey = key("CAFE_SESSION_KEY");
const sessionKeyB = key("CAFE_SESSION_KEY_B");
const walletAddr = addressOf("CAFE_ALTANA_ADMIN_KEY");
const client = altanaClient(name);
const wallet = await createAltanaWallet(client, adminKey); // relay registration only, counterfactual, no tx
if (wallet.address.toLowerCase() !== walletAddr.toLowerCase()) throw new Error("unexpected wallet address");
const permissions = faceprintSessionPermissions({ registry, token: USDC, capAtomic: CAP, period: PERIOD });
const expiry = Math.floor(Date.now() / 1000) + 2 * 3600;

console.log(JSON.stringify({ wallet: walletAddr, registry, token: `USDC ${USDC}`, cap: usdc(CAP), period: PERIOD, price: usdc(PRICE),
  celo: formatEther(await celoBal(walletAddr)), usdc: usdc(await usdcBal(walletAddr)) }, null, 2));

ev.grantQuotes = {};
for (const register of [false, true]) {
  const q = await quoteFaceprintGrant(client, { wallet, adminKey, sessionKey: register ? sessionKey : sessionKeyB, permissions, expiry, register });
  ev.grantQuotes[`register_${register}`] = q;
  console.log(`grant quote register:${register}:`, JSON.stringify(q.lines.map((l) => ({ kind: l.kind, value: formatEther(l.value), needed: formatEther(l.needed), fee: l.fee !== undefined ? formatEther(l.fee) : undefined, reason: l.reason }))));
}
save();
if (!send) { console.log("Plan only. Re-run with --send."); process.exit(0); }

const licenceId = await ensureLicence();
console.log(`licence #${licenceId} (synthetic, price ${usdc(PRICE)})`);
const service = walletFromEnv("SERVICE_PRIVATE_KEY", name);

async function runSuite(variant: "B_register_false" | "A_register_true", sKey: Hex, register: boolean) {
  const r: Record<string, any> = { register };
  ev[variant] = r;
  console.log(`\n===== variant ${variant}`);

  // grant
  const celoBeforeGrant = await celoBal(walletAddr);
  const session = await grantFaceprintSession(client, { wallet, adminKey, sessionKey: sKey, permissions, expiry, register });
  const registration = await session.registration;
  const celoAfterGrant = await celoBal(walletAddr);
  const grantTag = session.transactionHash ? await verifyTagged(pub, session.transactionHash) : null;
  // cast: Altana types its own viem PublicClient; same runtime object
  const checkers = await approvedSignatureCheckers(pub as never, walletAddr, session.keyHash);
  r.grant = {
    status: session.status, tx: session.transactionHash, keyHash: session.keyHash, keyId: session.keyId, expiry,
    legs: session.legs, registration, celoSpent: formatEther(celoBeforeGrant - celoAfterGrant), tag: grantTag,
    approvedSignatureCheckers: checkers, permissions,
  };
  save();
  console.log(`grant ${session.status} ${session.transactionHash ? txUrl(name, session.transactionHash) : ""}; CELO spent ${r.grant.celoSpent}; checkers ${JSON.stringify(checkers)}`);
  if (session.status !== "granted") throw new Error(`grant failed (${variant}); see legs`);

  const spent = async () => {
    const infos = await pub.readContract({ address: walletAddr, abi: spendInfosAbi, functionName: "spendInfos", args: [session.keyHash] });
    const i = infos.find((x) => x.token.toLowerCase() === USDC.toLowerCase());
    return i?.currentSpent ?? 0n;
  };

  async function attempt(label: string, calls: { to: Address; data: Hex }[], feeToken: Address = NATIVE_TOKEN) {
    const before = { celo: await celoBal(walletAddr), spent: await spent() };
    let quote: unknown = null;
    try { quote = await quoteAsSession(client, session, calls, feeToken); } catch (e) { quote = { error: errInfo(e) }; }
    try {
      const x = await executeAsSession(client, session, calls, process.env, feeToken);
      const tag = x.transactionHash ? await verifyTagged(pub, x.transactionHash as Hash) : null;
      const after = { celo: await celoBal(walletAddr), spent: await spent() };
      const out = { label, ok: x.status === "CONFIRMED", status: x.status, tx: x.transactionHash, feeToken: x.feeToken,
        celoFee: formatEther(before.celo - after.celo), spentBefore: before.spent, spentAfter: after.spent, tag, quote };
      console.log(`${label}: ${x.status} ${x.transactionHash ? txUrl(name, x.transactionHash as Hash) : ""} spent ${usdc(after.spent)}; tag ${tag?.ours ? "OK" : "missing"} (${tag?.decoded?.codes.join(",")})`);
      return out;
    } catch (e) {
      const out = { label, ok: false, blocked: true, error: errInfo(e), spentBefore: before.spent, spentAfter: await spent(), quote };
      console.log(`${label}: BLOCKED - ${out.error.code ?? ""} ${out.error.statement ?? out.error.message.slice(0, 300)}`);
      return out;
    }
  }

  const tests: Record<string, any> = {};
  r.tests = tests;
  const j1 = job(`${variant}-t1`);
  tests.t1_payWithinCap = { jobId: j1, ...(await attempt("1 approve+pay 0.02 (within cap)", payCalls(licenceId, j1, PRICE))) };
  save();
  const j2 = job(`${variant}-t2`);
  tests.t2_payOverCap = { jobId: j2, ...(await attempt("2 approve+pay 0.04 (0.02 spent + 0.04 > 0.05 cap)", payCalls(licenceId, j2, 2n * PRICE))) };
  save();
  tests.t3a_wrongSelector = await attempt("3a USDC.transfer (allowlisted contract, not allowlisted selector)", [
    { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [ev.licence.creator, 1n] }) },
  ]);
  tests.t3b_wrongContract = await attempt("3b ERC-8004 register (not allowlisted contract)", [
    { to: net.erc8004.identity, data: encodeFunctionData({ abi: identityRegistryAbi, functionName: "register", args: ["data:,x"] }) },
  ]);
  save();
  // Do relay fees count against the cap? Pay 0.02 with the fee in USDC: 0.02 + 0.02 + fee vs 0.05.
  const jf = job(`${variant}-fee`);
  tests.fee_payFeeInUsdc = { jobId: jf, ...(await attempt("fee-test approve+pay 0.02, relay fee in USDC", payCalls(licenceId, jf, PRICE), USDC)) };
  save();

  // revoke, then pay again
  const celoBeforeRevoke = await celoBal(walletAddr);
  try {
    const x = await revokeAltanaSession(client, { wallet, adminKey, session });
    const tag = x.transactionHash ? await verifyTagged(pub, x.transactionHash as Hash) : null;
    tests.t4_revoke = { ok: true, status: x.status, tx: x.transactionHash, legs: x.legs,
      celoSpent: formatEther(celoBeforeRevoke - (await celoBal(walletAddr))), tag };
    console.log(`4 revoke: ${x.status} ${x.transactionHash ? txUrl(name, x.transactionHash as Hash) : ""}; legs ${x.legs?.length}`);
  } catch (e) {
    tests.t4_revoke = { ok: false, error: errInfo(e) };
    console.log("4 revoke FAILED", errInfo(e).message.slice(0, 300));
  }
  save();
  const j4 = job(`${variant}-t4`);
  tests.t4_payAfterRevoke = { jobId: j4, ...(await attempt("4 approve+pay after revoke", payCalls(licenceId, j4, PRICE))) };
  save();

  // end-to-end: the service settles the paid jobs with synthetic render hashes
  r.settles = [];
  for (const t of [tests.t1_payWithinCap, tests.fee_payFeeInUsdc]) {
    if (!t?.ok) continue;
    const renderHash = keccak256(toHex(`synthetic-render:${t.jobId}`));
    const promptHash = keccak256(toHex(`synthetic-prompt:${t.jobId}`));
    const hash = await writeTagged(service, { address: registry, abi: faceprintRegistryAbi, functionName: "settle", args: [t.jobId, renderHash, promptHash] });
    await confirmTagged(name, hash);
    r.settles.push({ jobId: t.jobId, renderHash, promptHash, tx: hash });
  }
  save();
}

const only = process.argv.find((a) => a.startsWith("--variant="))?.slice(10);
if (!only || only === "B") await runSuite("B_register_false", sessionKeyB, false);
if (!only || only === "A") await runSuite("A_register_true", sessionKey, true);
ev.finishedAt = new Date().toISOString();
save();
console.log("done -> deployments/altana-spike-sepolia.json");

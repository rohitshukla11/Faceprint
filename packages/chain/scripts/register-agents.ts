/**
 * Register Faceprint's agents in the canonical ERC-8004 IdentityRegistry via
 * the tagged sender, then (after Self Agent ID registration) cross-link both
 * registry IDs in each agent's registration record.
 *
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain agents:register                 # dry run
 *   … agents:register -- --send            # register agents not yet in deployments/*.json
 *   … agents:register -- --link [--send]   # setAgentURI with canonical + Self cross-links (dry run without --send)
 *   … agents:register -- --rename --only=brand-agent [--send]  # setAgentURI with the current record (name/description
 *                                           changed, e.g. café → running club); Sepolia only, dry run without --send
 *   … agents:register -- --only=anon-bot   # restrict to some agents (comma list)
 *   … agents:register -- --adopt [--send]  # move an agent from a retired owner key to the user's account
 *   … agents:register -- --set-wallet [--send]  # setAgentWallet to the Altana wallet (signed by it)
 *
 * One account type (docs/ACCOUNTS.md): the brand's agent is owned by the user's
 * account (USER_PRIVATE_KEY). Platform agents stay on platform keys.
 * ALTANA_WALLET_KEY_VAR names the key whose EOA is the Altana wallet
 * (default BRAND_ALTANA_ADMIN_KEY; USER_PRIVATE_KEY if the account's own EOA is it).
 */
import { encodeFunctionData, formatEther, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { publicClientFor, walletFromEnv, type ChainName } from "../src/chains.js";
import { agentWalletDomain, agentWalletTypes, caip10, fromDataUri, identityRegistryAbi, registeredAgentId, registrationRecord, toDataUri, type AgentRegistration } from "../src/erc8004.js";
import { NETWORKS } from "../src/networks.js";
import { getAttributionCode, tagData, writeTagged } from "../src/tagged.js";
import { addressOf, confirmTagged, key, loadEnv, loadUserKey, readDeployments, txUrl, writeDeployments } from "./lib.js";

const REPO = "https://github.com/rohitshukla11/Faceprint";

export interface AgentDef {
  id: "faceprint-service" | "brand-agent" | "anon-bot";
  keyVar: string;
  /** a retired owner key this agent may still sit on (moved with --adopt) */
  legacyKeyVar?: string;
  self: boolean;
  record: (name: ChainName) => Parameters<typeof registrationRecord>[0];
}

const ALTANA_WALLET_KEY_VAR = process.env.ALTANA_WALLET_KEY_VAR ?? "BRAND_ALTANA_ADMIN_KEY";

export const AGENTS: AgentDef[] = [
  {
    id: "faceprint-service",
    keyVar: "SERVICE_PRIVATE_KEY",
    self: true,
    record: () => ({
      name: "faceprint-service",
      description:
        "Faceprint render service: AI ad renders of creators who licensed their face on-chain (FaceprintRegistry on Celo). " +
        "Pay per render over x402; consent is checked on-chain before every render and is revocable any time.",
      services: [{ name: "web", endpoint: REPO }],
      x402Support: true,
      active: true,
      supportedTrust: ["reputation"],
    }),
  },
  {
    id: "brand-agent",
    keyVar: "USER_PRIVATE_KEY",
    legacyKeyVar: "BRAND_AGENT_PRIVATE_KEY",
    self: true,
    record: (name) => ({
      name: "brand-agent",
      description:
        "Brand agent for a local running club (demo), owned by a Faceprint user account. Buys Faceprint renders from its Altana smart wallet under an on-chain " +
        "session key: spend cap, contract allowlist, expiry.",
      services: [
        { name: "web", endpoint: REPO },
        { name: "agentWallet", endpoint: caip10(NETWORKS[name].chainId, addressOf(ALTANA_WALLET_KEY_VAR)) },
      ],
      x402Support: false,
      active: true,
    }),
  },
  {
    id: "anon-bot",
    keyVar: "ANON_BOT_PRIVATE_KEY",
    self: false,
    record: () => ({
      name: "anon-bot",
      description: "Unverified demo agent with no Self Agent ID. Faceprint refuses it: no human behind it.",
      services: [{ name: "web", endpoint: REPO }],
      x402Support: false,
      active: true,
    }),
  },
];

const name = loadEnv();
const net = NETWORKS[name];
const argv = process.argv;
if (!process.env.USER_PRIVATE_KEY && process.argv.some((a) => a.startsWith("--only=") && a.includes("brand-agent"))) loadUserKey();
const send = argv.includes("--send");
const mode = argv.includes("--rename") ? "rename" : argv.includes("--link") ? "link" : argv.includes("--adopt") ? "adopt" : argv.includes("--set-wallet") ? "set-wallet" : send ? "send" : "dry-run";
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const agents = AGENTS.filter((a) => !only || only.includes(a.id));
getAttributionCode(); // fail fast: nothing untagged

const client = publicClientFor(name);
const fees = await client.estimateFeesPerGas();
const d = readDeployments(name);
d.agents ??= {};

function crossLinks(a: AgentDef): AgentRegistration[] {
  const rec = d.agents[a.id] ?? {};
  const links: AgentRegistration[] = [];
  if (rec.erc8004AgentId) links.push({ agentId: Number(rec.erc8004AgentId), agentRegistry: caip10(net.chainId, net.erc8004.identity) });
  // the Self Agent ID may live on another chain than the payments (SELF_CHAIN: mainnet by default)
  const selfNet = NETWORKS[(rec.selfChain as ChainName | undefined) ?? name];
  if (rec.selfAgentId) links.push({ agentId: Number(rec.selfAgentId), agentRegistry: caip10(selfNet.chainId, selfNet.self.registry) });
  return links;
}

// --adopt: move agents off a retired owner key onto the key the model says owns them.
if (mode === "adopt") {
  for (const a of agents) {
    const id = d.agents[a.id]?.erc8004AgentId;
    if (!id || !a.legacyKeyVar) continue;
    const onchain = await client.readContract({ address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "ownerOf", args: [BigInt(id)] });
    const target = addressOf(a.keyVar), legacy = addressOf(a.legacyKeyVar);
    if (onchain.toLowerCase() === target.toLowerCase()) { console.log(`${a.id}: agentId ${id} already owned by ${target}`); continue; }
    if (onchain.toLowerCase() !== legacy.toLowerCase()) throw new Error(`${a.id}: owner ${onchain} is neither ${target} nor the retired ${legacy}`);
    console.log(JSON.stringify({ agent: a.id, mode, agentId: id, from: legacy, to: target, note: "transfer clears agentWallet; run --set-wallet after" }));
    if (!send) continue;
    const hash = await writeTagged(walletFromEnv(a.legacyKeyVar, name), {
      address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "transferFrom", args: [legacy, target, BigInt(id)],
    });
    await confirmTagged(name, hash);
    d.agents[a.id] = { ...d.agents[a.id], owner: target, previousOwner: legacy, adoptTx: hash };
    writeDeployments(name, d);
  }
  process.exit(0);
}

// --set-wallet: the Altana wallet signs AgentWalletSet; the agent's owner submits it.
if (mode === "set-wallet") {
  for (const a of agents.filter((x) => x.id === "brand-agent")) {
    const id = d.agents[a.id]?.erc8004AgentId;
    if (!id) { console.log(`${a.id}: not registered`); continue; }
    const owner = addressOf(a.keyVar);
    const walletAccount = privateKeyToAccount(key(ALTANA_WALLET_KEY_VAR) as Hex);
    const current = await client.readContract({ address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "getAgentWallet", args: [BigInt(id)] });
    console.log(JSON.stringify({ agent: a.id, mode, agentId: id, owner, current, newWallet: walletAccount.address, signer: ALTANA_WALLET_KEY_VAR }));
    if (current.toLowerCase() === walletAccount.address.toLowerCase()) { console.log("  already set"); continue; }
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 240);
    const signature = await walletAccount.signTypedData({
      domain: agentWalletDomain(net.chainId, net.erc8004.identity), types: agentWalletTypes, primaryType: "AgentWalletSet",
      message: { agentId: BigInt(id), newWallet: walletAccount.address, owner, deadline },
    });
    const gas = await client.estimateGas({ account: owner, to: net.erc8004.identity, data: tagData(encodeFunctionData({ abi: identityRegistryAbi, functionName: "setAgentWallet", args: [BigInt(id), walletAccount.address, deadline, signature] })) });
    console.log(JSON.stringify({ estimatedGas: gas.toString(), celoAtMaxFee: formatEther(gas * fees.maxFeePerGas!) }));
    if (!send) continue;
    const hash = await writeTagged(walletFromEnv(a.keyVar, name), {
      address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "setAgentWallet", args: [BigInt(id), walletAccount.address, deadline, signature],
    });
    await confirmTagged(name, hash);
    d.agents[a.id] = { ...d.agents[a.id], agentWallet: walletAccount.address, setWalletTx: hash };
    writeDeployments(name, d);
  }
  process.exit(0);
}

let totalCelo = 0n;
for (const a of agents) {
  const owner: Address = addressOf(a.keyVar);
  const existing = d.agents[a.id];
  const isLink = mode === "link" || mode === "rename";
  const uri = toDataUri(registrationRecord({ ...a.record(name), registrations: isLink ? crossLinks(a) : [] }));
  if (isLink && !existing?.erc8004AgentId) { console.log(`${a.id}: not registered yet, skip link`); continue; }
  if (isLink && a.self && !existing?.selfAgentId) { console.log(`${a.id}: Self Agent ID missing, skip link`); continue; }
  if (mode === "rename") {
    const current = await client.readContract({ address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "tokenURI", args: [BigInt(existing.erc8004AgentId)] });
    const was = (() => { try { return fromDataUri(current); } catch { return undefined; } })();
    const now = a.record(name);
    console.log(JSON.stringify({ agent: a.id, agentId: existing.erc8004AgentId, name: { from: was?.name, to: now.name }, description: { from: was?.description, to: now.description } }));
    if (current === uri) { console.log(`${a.id}: on-chain record already current, nothing to send`); continue; }
  }
  if (!isLink && existing?.erc8004AgentId) { console.log(`${a.id}: already agentId ${existing.erc8004AgentId}, skip`); continue; }

  const data = isLink
    ? encodeFunctionData({ abi: identityRegistryAbi, functionName: "setAgentURI", args: [BigInt(existing.erc8004AgentId), uri] })
    : encodeFunctionData({ abi: identityRegistryAbi, functionName: "register", args: [uri] });
  const gas = await client.estimateGas({ account: owner, to: net.erc8004.identity, data: tagData(data) });
  const celo = gas * fees.maxFeePerGas!;
  totalCelo += celo;
  const bal = await client.getBalance({ address: owner });
  console.log(JSON.stringify({
    agent: a.id, mode, owner, registry: net.erc8004.identity,
    call: isLink ? `setAgentURI(${existing.erc8004AgentId}, data:…)` : "register(data:…)",
    uriBytes: uri.length, estimatedGas: gas.toString(), celoAtMaxFee: formatEther(celo), ownerBalance: formatEther(bal),
    links: isLink ? crossLinks(a) : undefined,
  }));
  if (mode === "dry-run" || (isLink && !send)) continue; // --link alone is a dry run, like --adopt and --set-wallet
  if (mode === "rename" && name !== "celoSepolia") throw new Error("--rename sends on Celo Sepolia only (mainnet needs the user's confirm: dry run only)");
  if (bal < celo) throw new Error(`${a.id} owner ${owner} needs ~${formatEther(celo)} CELO`);

  const wallet = walletFromEnv(a.keyVar, name);
  if (isLink) {
    const hash = await writeTagged(wallet, { address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "setAgentURI", args: [BigInt(existing.erc8004AgentId), uri] });
    await confirmTagged(name, hash);
    d.agents[a.id] = mode === "rename"
      ? { ...existing, renameTx: hash, registrations: crossLinks(a) }
      : { ...existing, linkTx: hash, registrations: crossLinks(a) };
    console.log(`  ${a.id}: setAgentURI ${txUrl(name, hash)}`);
  } else {
    const hash = await writeTagged(wallet, { address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "register", args: [uri] });
    const { receipt } = await confirmTagged(name, hash);
    const agentId = registeredAgentId(receipt.logs, net.erc8004.identity, owner);
    console.log(`  ${a.id} → ERC-8004 agentId ${agentId}  ${txUrl(name, hash)}`);
    d.agents[a.id] = { ...existing, owner, erc8004Registry: net.erc8004.identity, erc8004AgentId: agentId, registerTx: hash, self: a.self, tagVerified: true };
  }
  writeDeployments(name, d);
}
console.log(`total CELO at max fee: ${formatEther(totalCelo)} (${mode}${(mode === "link" || mode === "rename") && !send ? ", dry run: add --send" : ""})`);

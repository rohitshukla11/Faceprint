/**
 * Register Faceprint's agents in the canonical ERC-8004 IdentityRegistry via
 * the tagged sender, then (after Self Agent ID registration) cross-link both
 * registry IDs in each agent's registration record.
 *
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain agents:register                 # dry run
 *   … agents:register -- --send            # register agents not yet in deployments/*.json
 *   … agents:register -- --link            # setAgentURI with canonical + Self cross-links
 *   … agents:register -- --only=anon-bot   # restrict to some agents (comma list)
 */
import { encodeFunctionData, formatEther, type Address } from "viem";
import { publicClientFor, walletFromEnv, type ChainName } from "../src/chains.js";
import { caip10, identityRegistryAbi, registeredAgentId, registrationRecord, toDataUri, type AgentRegistration } from "../src/erc8004.js";
import { NETWORKS } from "../src/networks.js";
import { getAttributionCode, tagData, writeTagged } from "../src/tagged.js";
import { addressOf, confirmTagged, loadEnv, readDeployments, txUrl, writeDeployments } from "./lib.js";

const REPO = "https://github.com/rohitshukla11/Faceprint";

export interface AgentDef {
  id: "faceprint-service" | "cafe-agent" | "anon-bot";
  keyVar: string;
  self: boolean;
  record: (name: ChainName) => Parameters<typeof registrationRecord>[0];
}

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
    id: "cafe-agent",
    keyVar: "CAFE_AGENT_PRIVATE_KEY",
    self: true,
    record: (name) => ({
      name: "cafe-agent",
      description:
        "Brand agent for a café (synthetic demo). Buys Faceprint renders from its Altana smart wallet under an on-chain " +
        "session key: spend cap, contract allowlist, expiry.",
      services: [
        { name: "web", endpoint: REPO },
        { name: "agentWallet", endpoint: caip10(NETWORKS[name].chainId, addressOf("CAFE_ALTANA_ADMIN_KEY")) },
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
const mode = process.argv.includes("--link") ? "link" : process.argv.includes("--send") ? "send" : "dry-run";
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
  if (rec.selfAgentId) links.push({ agentId: Number(rec.selfAgentId), agentRegistry: caip10(net.chainId, net.self.registry) });
  return links;
}

let totalCelo = 0n;
for (const a of agents) {
  const owner: Address = addressOf(a.keyVar);
  const existing = d.agents[a.id];
  const uri = toDataUri(registrationRecord({ ...a.record(name), registrations: mode === "link" ? crossLinks(a) : [] }));
  const isLink = mode === "link";
  if (isLink && !existing?.erc8004AgentId) { console.log(`${a.id}: not registered yet, skip link`); continue; }
  if (isLink && a.self && !existing?.selfAgentId) { console.log(`${a.id}: Self Agent ID missing, skip link`); continue; }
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
  if (mode === "dry-run") continue;
  if (bal < celo) throw new Error(`${a.id} owner ${owner} needs ~${formatEther(celo)} CELO`);

  const wallet = walletFromEnv(a.keyVar, name);
  if (isLink) {
    const hash = await writeTagged(wallet, { address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "setAgentURI", args: [BigInt(existing.erc8004AgentId), uri] });
    await confirmTagged(name, hash);
    d.agents[a.id] = { ...existing, linkTx: hash, registrations: crossLinks(a) };
  } else {
    const hash = await writeTagged(wallet, { address: net.erc8004.identity, abi: identityRegistryAbi, functionName: "register", args: [uri] });
    const { receipt } = await confirmTagged(name, hash);
    const agentId = registeredAgentId(receipt.logs, net.erc8004.identity, owner);
    console.log(`  ${a.id} → ERC-8004 agentId ${agentId}  ${txUrl(name, hash)}`);
    d.agents[a.id] = { ...existing, owner, erc8004Registry: net.erc8004.identity, erc8004AgentId: agentId, registerTx: hash, self: a.self, tagVerified: true };
  }
  writeDeployments(name, d);
}
console.log(`total CELO at max fee: ${formatEther(totalCelo)} (${mode})`);

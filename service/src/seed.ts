/**
 * One-time adoption of the brand agent made with the CLI (a local running club's
 * agent: Self #269 on mainnet, ERC-8004 #1231, Altana session from grant:session)
 * as a managed agent of its owner, so the dashboard can drive it. Reads the
 * gitignored local files once, seals the keys into the store, and never prints them.
 * Agents seeded before the rename (as "cafe agent") are renamed in place, never re-seeded.
 */
import { existsSync, readFileSync } from "node:fs";
import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { ChainName } from "@faceprint/chain";
import type { AgentStore, GrantedSession } from "./brand.js";
import type { Store } from "./store.js";

export const BRAND_AGENT_NAME = "brand agent (a local running club)";

const capOf = (session: GrantedSession) => {
  const spend = (session.permissions as { spend?: { limit: { $bigint?: string } | string }[] }).spend?.[0]?.limit;
  return typeof spend === "object" ? spend?.$bigint ?? "0" : String(spend ?? "0");
};

export async function seedBrandAgent(d: { root: URL; chain: ChainName; selfChain: ChainName; store: Store; agents: AgentStore }) {
  const read = (f: string) => { const p = new URL(f, d.root); if (!existsSync(p)) throw new Error(`no ${f}`); return JSON.parse(readFileSync(p, "utf8")); };
  const agents = read(`deployments/${d.chain === "celo" ? "mainnet" : "sepolia"}.json`).agents ?? {};
  const dep = agents["brand-agent"] ?? agents["cafe-agent"];
  const seeded = (await d.store.get<string>("seeded:brand-agent")) ?? (await d.store.get<string>("seeded:cafe-agent"));
  if (seeded) {
    if (dep?.owner) {
      const a = (await d.agents.list(dep.owner as Address)).find((x) => x.id === seeded);
      if (a && (a.name !== BRAND_AGENT_NAME || a.seededFrom?.includes("cafe"))) {
        a.name = BRAND_AGENT_NAME;
        if (a.seededFrom) a.seededFrom = "CLI (brand-agent)";
        await d.agents.save(a);
        console.log(`renamed managed agent ${a.id} to "${a.name}"`);
      }
      // a newer grant:session for the same session key (e.g. a raised daily cap) replaces the stored session
      const f = ".agent/brand-agent.altana-session.json";
      if (a && existsSync(new URL(f, d.root))) {
        const stored = read(f) as { chain: string; grantTx?: Hex; session: GrantedSession };
        if (stored.chain === d.chain && stored.grantTx && stored.grantTx !== a.session?.grantTx && stored.session.publicKey.toLowerCase() === a.sessionPublicKey.toLowerCase()) {
          a.session = { ...stored.session, publicKey: a.sessionPublicKey, capAtomic: capOf(stored.session), grantTx: stored.grantTx, grantedAt: "from grant:session" };
          await d.agents.save(a);
          console.log(`managed agent ${a.id}: session refreshed from ${f} (cap ${a.session.capAtomic} atomic/day)`);
        }
      }
    }
    await d.store.set("seeded:brand-agent", seeded);
    return;
  }
  if (!dep?.owner || !dep.erc8004AgentId) throw new Error("brand-agent not in deployments");
  const file = (base: string) => [base, base.replace("brand-agent", "cafe-agent")].find((f) => existsSync(new URL(f, d.root))) ?? base;
  const selfKey = read(file(`.self/brand-agent${d.selfChain === "celo" ? ".mainnet" : ""}.session.json`)).secrets?.agentPrivateKey as Hex | undefined;
  const sessionKey = (process.env.BRAND_AGENT_SESSION_KEY ?? process.env.CAFE_AGENT_SESSION_KEY) as Hex | undefined;
  if (!selfKey || !sessionKey || !/^0x[0-9a-fA-F]{64}$/.test(sessionKey)) throw new Error("brand agent keys missing");
  const stored = read(file(".agent/brand-agent.altana-session.json")) as { chain: string; grantTx?: Hex; session: GrantedSession };
  if (stored.chain !== d.chain) throw new Error(`stored Altana session is for ${stored.chain}`);
  const capAtomic = capOf(stored.session);
  const a = await d.agents.create(dep.owner, BRAND_AGENT_NAME, d.selfChain, { self: selfKey, session: sessionKey }, {
    selfAgentId: dep.selfAgentId, erc8004AgentId: String(dep.erc8004AgentId), seededFrom: "CLI (brand-agent)",
  });
  if (a.selfAddress.toLowerCase() !== String(dep.selfAgentKey ?? a.selfAddress).toLowerCase()) throw new Error("Self key does not match deployments");
  a.session = { ...stored.session, publicKey: a.sessionPublicKey, capAtomic, grantTx: stored.grantTx, grantedAt: "from grant:session" };
  if (stored.session.publicKey.toLowerCase() !== a.sessionPublicKey.toLowerCase()) throw new Error("session key does not match the granted session");
  await d.agents.save(a);
  await d.store.set("seeded:brand-agent", a.id);
  console.log(`seeded managed agent "${a.name}" for ${a.owner}: Self ${a.selfAddress}, session ${a.sessionAddress}`);
}

/**
 * Adopt the CLI brand agent on a host that has no local key files (the live site): its Self key comes from
 * BRAND_AGENT_SELF_KEY, is sealed into the store once and never printed. The agent has no Altana session here, so it
 * pays x402 `exact` from its own key (payFrom: "self-key"). Before adopting, the caller checks on-chain that the key
 * is a Self agent owned by the brand agent's recorded owner. Idempotent: an agent with the same Self address is kept.
 */
export async function adoptBrandAgentKey(d: {
  root: URL; chain: ChainName; selfChain: ChainName; store: Store; agents: AgentStore; key: Hex;
  selfOwner: (address: Address) => Promise<{ owner?: Address; selfAgentId?: string }>;
}) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(d.key)) throw new Error("BRAND_AGENT_SELF_KEY is not a private key");
  const deps = JSON.parse(readFileSync(new URL(`deployments/${d.chain === "celo" ? "mainnet" : "sepolia"}.json`, d.root), "utf8"));
  const dep = deps.agents?.["brand-agent"];
  if (!dep?.owner || !dep.erc8004AgentId) throw new Error("brand-agent not in deployments");
  const address = privateKeyToAccount(d.key).address;
  const existing = (await d.agents.list(dep.owner as Address)).find((a) => a.selfAddress.toLowerCase() === address.toLowerCase());
  if (existing) {
    if (existing.payFrom !== "self-key") { existing.payFrom = "self-key"; await d.agents.save(existing); }
    return existing;
  }
  const s = await d.selfOwner(address);
  if (!s.owner || s.owner.toLowerCase() !== String(dep.owner).toLowerCase()) throw new Error("this key is not a Self agent of the brand agent's owner");
  const a = await d.agents.create(dep.owner as Address, BRAND_AGENT_NAME, d.selfChain, { self: d.key, session: generatePrivateKey() }, {
    selfAgentId: s.selfAgentId ?? dep.selfAgentId, erc8004AgentId: String(dep.erc8004AgentId), seededFrom: "CLI (brand-agent)", payFrom: "self-key",
  });
  console.log(`adopted managed agent "${a.name}" for ${a.owner}: Self ${a.selfAddress}, pays x402 exact from its own key`);
  return a;
}

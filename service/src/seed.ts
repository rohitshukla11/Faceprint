/**
 * One-time adoption of the cafe agent made with the CLI (Self #269 on mainnet,
 * ERC-8004 #1231, Altana session from grant:session) as a managed agent of its
 * owner, so the dashboard can drive it. Reads the gitignored local files once,
 * seals the keys into the store, and never prints them.
 */
import { existsSync, readFileSync } from "node:fs";
import type { Hex } from "viem";
import type { ChainName } from "@faceprint/chain";
import type { AgentStore, GrantedSession } from "./brand.js";
import type { Store } from "./store.js";

export async function seedCafeAgent(d: { root: URL; chain: ChainName; selfChain: ChainName; store: Store; agents: AgentStore }) {
  if (await d.store.get("seeded:cafe-agent")) return;
  const read = (f: string) => { const p = new URL(f, d.root); if (!existsSync(p)) throw new Error(`no ${f}`); return JSON.parse(readFileSync(p, "utf8")); };
  const dep = read(`deployments/${d.chain === "celo" ? "mainnet" : "sepolia"}.json`).agents?.["cafe-agent"];
  if (!dep?.owner || !dep.erc8004AgentId) throw new Error("cafe-agent not in deployments");
  const selfFile = `.self/cafe-agent${d.selfChain === "celo" ? ".mainnet" : ""}.session.json`;
  const selfKey = read(selfFile).secrets?.agentPrivateKey as Hex | undefined;
  const sessionKey = process.env.CAFE_AGENT_SESSION_KEY as Hex | undefined;
  if (!selfKey || !sessionKey || !/^0x[0-9a-fA-F]{64}$/.test(sessionKey)) throw new Error("cafe agent keys missing");
  const stored = read(".agent/cafe-agent.altana-session.json") as { chain: string; grantTx?: Hex; session: GrantedSession };
  if (stored.chain !== d.chain) throw new Error(`stored Altana session is for ${stored.chain}`);
  const spend = (stored.session.permissions as { spend?: { limit: { $bigint?: string } | string }[] }).spend?.[0]?.limit;
  const capAtomic = typeof spend === "object" ? spend?.$bigint ?? "0" : String(spend ?? "0");
  const a = await d.agents.create(dep.owner, "cafe agent", d.selfChain, { self: selfKey, session: sessionKey }, {
    selfAgentId: dep.selfAgentId, erc8004AgentId: String(dep.erc8004AgentId), seededFrom: "CLI (cafe-agent)",
  });
  if (a.selfAddress.toLowerCase() !== String(dep.selfAgentKey ?? a.selfAddress).toLowerCase()) throw new Error("Self key does not match deployments");
  a.session = { ...stored.session, publicKey: a.sessionPublicKey, capAtomic, grantTx: stored.grantTx, grantedAt: "from grant:session" };
  if (stored.session.publicKey.toLowerCase() !== a.sessionPublicKey.toLowerCase()) throw new Error("session key does not match the granted session");
  await d.agents.save(a);
  await d.store.set("seeded:cafe-agent", a.id);
  console.log(`seeded managed agent "${a.name}" for ${a.owner}: Self ${a.selfAddress}, session ${a.sessionAddress}`);
}

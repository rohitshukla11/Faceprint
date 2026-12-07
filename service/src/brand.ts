/**
 * Managed brand agents, creator views, receipt verify and the anonymous-bot demo.
 *
 * A managed agent runs on this service: its two private keys (Self Agent ID key,
 * Altana session key) are generated here and sealed at rest (KeyBox). It can only
 * spend inside the Altana session its owner grants from the dashboard: the owner's
 * admin key signs the grant for the agent's PUBLIC session key, with an allowlist
 * fixed to USDC.approve + FaceprintRegistry.pay and a daily cap, and the owner can
 * revoke that session at any time (on-chain, no service involvement).
 *
 *   (bearer = account login, see auth.ts)
 *   GET    /brand/agents                       agents + Self / ERC-8004 / session status, budget used today
 *   POST   /brand/agents {name}                create a managed agent (keys generated and sealed here)
 *   POST   /brand/agents/:id/self              Self Agent ID registration: handoff URL (shows the QR)
 *   GET    /brand/agents/:id/self              poll: registered on Self?
 *   POST   /brand/agents/:id/erc8004 {agentId} link the ERC-8004 identity the owner registered
 *   POST   /brand/agents/:id/session {…}       record the session the owner granted (checked on-chain)
 *   DELETE /brand/agents/:id/session           forget it after the owner's revoke (checked on-chain)
 *   POST   /brand/agents/:id/render {licenceId, format, prompt, media?}   SSE: self → quote → pay → render → (video) → receipt
 *   GET    /brand/receipts                     receipts paid by the account's wallets, labelled (videos: a 5-minute private link)
 *   GET    /creator/:address/licences          licences, renders and earnings (public chain data)
 *   GET    /verify/:q                          receipt by tx hash or renderHash
 *   POST   /anon/render                        an agent with no Self ID tries: refused before any 402
 */
import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { SelfAgent, buildAdvancedRegisterUserDataAscii, signRegistrationChallenge } from "@selfxyz/agent-sdk";
import { NETWORKS, type ChainName } from "@faceprint/chain";
import { APPROVE_SIGNATURE, PAY_SIGNATURE, accountHasKey, keyHashForSessionOrKey, sessionFromStored, type StoredSession } from "@faceprint/chain/altana";
import { runRender, type Step } from "@faceprint/agent/core";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getAddress, keccak256, type Address, type Hex, type PublicClient } from "viem";
import { randomBytes } from "node:crypto";
import type { Auth } from "./auth.js";
import type { ServiceConfig } from "./config.js";
import type { KeyBox } from "./keybox.js";
import type { Ledger, ReceiptRow } from "./ledger.js";
import type { MediaVault } from "./media.js";
import type { Store } from "./store.js";
import type { VideoStore } from "./videoStore.js";

export const SELF_APP_URL = "https://agent-api.self.xyz";
export const SELF_DISCLOSURES = { minimumAge: 18, ofac: true } as const;
const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export type GrantedSession = StoredSession & { capAtomic: string; grantTx?: Hex; grantedAt: string };
export type ManagedAgent = {
  id: string;
  owner: Address;
  name: string;
  createdAt: string;
  selfAddress: Address;
  sessionAddress: Address;
  sessionPublicKey: Hex;
  sealed: { self: string; session: string };
  selfChain: ChainName;
  selfAgentId?: string;
  erc8004AgentId?: string;
  session?: GrantedSession;
  revoked?: { publicKey: Hex; at: string; tx?: Hex }[];
  selfRegistration?: { url: string; expiresAt: string };
  seededFrom?: string;
  /** adopted agents only: with no live Altana session, pay x402 `exact` from the agent's own (Self) key */
  payFrom?: "self-key";
};
/** What a route may return: never the sealed keys. */
const publicView = ({ sealed: _s, ...a }: ManagedAgent) => a;

export class AgentStore {
  constructor(private readonly store: Store, private readonly box: KeyBox) {}
  async list(owner: Address): Promise<ManagedAgent[]> {
    const ids = (await this.store.get<string[]>(`agents:${owner.toLowerCase()}`)) ?? [];
    return (await Promise.all(ids.map((id) => this.get(id)))).filter((a): a is ManagedAgent => !!a);
  }
  get(id: string) { return this.store.get<ManagedAgent>(`agent:${id}`); }
  async save(a: ManagedAgent) {
    await this.store.set(`agent:${a.id}`, a);
    const key = `agents:${a.owner.toLowerCase()}`;
    const ids = (await this.store.get<string[]>(key)) ?? [];
    if (!ids.includes(a.id)) await this.store.set(key, [...ids, a.id]);
  }
  /** Create with fresh keys, or adopt existing keys (seeding a CLI-made agent). */
  async create(owner: Address, name: string, selfChain: ChainName, keys?: { self: Hex; session: Hex }, extra: Partial<ManagedAgent> = {}) {
    const id = randomBytes(8).toString("hex");
    const selfKey = keys?.self ?? generatePrivateKey();
    const sessionKey = keys?.session ?? generatePrivateKey();
    const session = privateKeyToAccount(sessionKey);
    const a: ManagedAgent = {
      id, owner: getAddress(owner), name, createdAt: new Date().toISOString(), selfChain,
      selfAddress: privateKeyToAccount(selfKey).address, sessionAddress: session.address, sessionPublicKey: session.publicKey,
      sealed: { self: this.box.seal(selfKey, `${id}:self`), session: this.box.seal(sessionKey, `${id}:session`) },
      ...extra,
    };
    await this.save(a);
    return a;
  }
  selfKey(a: ManagedAgent) { return this.box.open(a.sealed.self, `${a.id}:self`); }
  sessionKey(a: ManagedAgent) { return this.box.open(a.sealed.session, `${a.id}:session`); }
}

/** The grant must be exactly the Faceprint allowlist: approve the network token, call registry.pay. */
export function checkGrantedPermissions(p: unknown, registry: Address, token: Address): string | undefined {
  const perms = p as { calls?: { to: string; signature: string }[]; spend?: { token: string; limit: unknown; period: string }[] };
  const calls = perms?.calls ?? [];
  if (calls.length !== 2) return "allowlist must be exactly USDC.approve and registry.pay";
  const ok = calls.some((c) => eq(c.to, token) && c.signature === APPROVE_SIGNATURE) && calls.some((c) => eq(c.to, registry) && c.signature === PAY_SIGNATURE);
  if (!ok) return "allowlist must be exactly USDC.approve and registry.pay";
  if (!perms.spend?.length || !perms.spend.every((s) => eq(s.token, token))) return "spend cap must be in the network token";
  return undefined;
}

export type BrandDeps = {
  app: Hono;
  config: ServiceConfig;
  store: Store;
  auth: Auth;
  agents: AgentStore;
  ledger: Ledger;
  /** public client of the payment chain (checks a session key is on the account) */
  pub: Pick<PublicClient, "readContract">;
  media?: MediaVault;
  /** rendered videos (private short-lived links in the brand's receipts) */
  videos?: VideoStore;
  /** rendered images (same private links) */
  images?: VideoStore;
  /** sends a request to this service's own /render (in-process) */
  selfFetch: (url: string, init: RequestInit) => Promise<Response>;
  /** for tests: replaces the Self request signer and on-chain key checks */
  signerFor?: (a: ManagedAgent, key: Hex) => { address: string; signRequest(m: string, u: string, b?: string): Promise<Record<string, string>> };
  hasKey?: (wallet: Address, publicKey: Hex) => Promise<boolean>;
  retryDelayMs?: number;
  /** the account holder's last Altana session, from the public deployment record (deployments/<net>.json altana) */
  altanaRecord?: { wallet: Address; capPerDay?: string; expiry?: string; grantTx?: Hex; revokeTx?: Hex };
};

export function mountBrand(d: BrandDeps) {
  const { app, config, auth, agents, ledger } = d;
  const net = NETWORKS[config.chain];
  const registry = config.registry;
  const token = net.token.address;
  const endpoint = `${config.publicUrl.replace(/\/$/, "")}/render`;
  const hasKey = d.hasKey ?? ((wallet: Address, pk: Hex) => accountHasKey(d.pub as never, wallet, keyHashForSessionOrKey(pk)));
  const signerFor = d.signerFor ?? ((a: ManagedAgent, key: Hex) => new SelfAgent({ privateKey: key, network: a.selfChain === "celo" ? "mainnet" : "testnet" }));
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const owned = async (c: { req: { header(n: string): string | undefined; param(n: string): string } }) => {
    const who = auth.verify(c.req.header("authorization"));
    if (!who) return { error: "login_required" as const };
    const a = await agents.get(c.req.param("id"));
    if (!a || !eq(a.owner, who)) return { error: "not_your_agent" as const };
    return { who, a };
  };

  app.get("/brand/agents", async (c) => {
    const who = auth.verify(c.req.header("authorization"));
    if (!who) return c.json({ error: "login_required" }, 401);
    const list = await agents.list(who);
    const out = await Promise.all(list.map(async (a) => {
      const self = await ledger.selfStatus(a.selfAddress).catch(() => ({ verified: false }));
      const erc = a.erc8004AgentId ? await ledger.erc8004(BigInt(a.erc8004AgentId)).catch(() => ({})) : {};
      const budget = a.session ? await ledger.sessionSpendToday(a.session.walletAddress, a.session.publicKey, token) : undefined;
      return { ...publicView(a), status: { self, erc8004: erc, budget, sessionLive: !!a.session && a.session.expiry * 1000 > Date.now() } };
    }));
    return c.json({ agents: out, managedNotice: MANAGED_NOTICE });
  });

  app.post("/brand/agents", async (c) => {
    const who = auth.verify(c.req.header("authorization"));
    if (!who) return c.json({ error: "login_required" }, 401);
    const b = (await c.req.json().catch(() => ({}))) as { name?: string };
    const name = (b.name ?? "brand agent").toString().slice(0, 60);
    if ((await agents.list(who)).length >= 5) return c.json({ error: "too_many_agents", reason: "at most 5 managed agents per account" }, 400);
    const a = await agents.create(who, name, config.selfChain);
    return c.json({ agent: publicView(a) });
  });

  app.post("/brand/agents/:id/self", async (c) => {
    const o = await owned(c);
    if ("error" in o) return c.json({ error: o.error }, 403);
    const { a } = o;
    const selfNet = NETWORKS[a.selfChain];
    const signed = await signRegistrationChallenge(agents.selfKey(a), { humanIdentifier: a.owner, chainId: selfNet.chainId, registryAddress: selfNet.self.registry, nonce: 0 });
    const userDefinedData = buildAdvancedRegisterUserDataAscii({ agentAddress: a.selfAddress, signature: { r: signed.r, s: signed.s, v: signed.v }, disclosures: SELF_DISCLOSURES });
    const expiresAt = new Date(Date.now() + 30 * 60_000);
    const payload = {
      version: 1, operation: "register", mode: "linked", chainId: selfNet.chainId, registryAddress: selfNet.self.registry,
      endpointType: a.selfChain === "celo" ? "celo" : "staging_celo", appName: "Self Agent ID", scope: "self-agent-id",
      humanIdentifier: a.owner, disclosures: { ...SELF_DISCLOSURES, nationality: false, name: false, date_of_birth: false, gender: false, issuing_state: false },
      userDefinedData, expiresAt: expiresAt.getTime(),
    };
    const url = `${SELF_APP_URL}/cli/register?payload=${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
    a.selfRegistration = { url, expiresAt: expiresAt.toISOString() };
    await agents.save(a);
    return c.json({ url, expiresAt: a.selfRegistration.expiresAt, agentAddress: a.selfAddress, human: a.owner, selfChain: a.selfChain, disclosures: SELF_DISCLOSURES });
  });

  app.get("/brand/agents/:id/self", async (c) => {
    const o = await owned(c);
    if ("error" in o) return c.json({ error: o.error }, 403);
    const s = await ledger.selfStatus(o.a.selfAddress);
    if (s.verified && s.selfAgentId && o.a.selfAgentId !== s.selfAgentId) { o.a.selfAgentId = s.selfAgentId; await agents.save(o.a); }
    return c.json(s);
  });

  app.post("/brand/agents/:id/erc8004", async (c) => {
    const o = await owned(c);
    if ("error" in o) return c.json({ error: o.error }, 403);
    const b = (await c.req.json().catch(() => ({}))) as { agentId?: string | number };
    if (!/^[0-9]+$/.test(String(b.agentId ?? ""))) return c.json({ error: "bad_request", reason: "agentId required" }, 400);
    const e = await ledger.erc8004(BigInt(String(b.agentId)));
    if (!eq(e.owner, o.a.owner)) return c.json({ error: "not_owner", reason: `ERC-8004 #${b.agentId} is not owned by ${o.a.owner}` }, 403);
    o.a.erc8004AgentId = String(b.agentId);
    await agents.save(o.a);
    return c.json({ ok: true, ...e });
  });

  app.post("/brand/agents/:id/session", async (c) => {
    const o = await owned(c);
    if ("error" in o) return c.json({ error: o.error }, 403);
    const b = (await c.req.json().catch(() => ({}))) as { walletAddress?: Address; publicKey?: Hex; expiry?: number; permissions?: unknown; capAtomic?: string; grantTx?: Hex };
    if (!b.walletAddress || !b.expiry || !b.permissions || !b.capAtomic) return c.json({ error: "bad_request", reason: "walletAddress, expiry, permissions, capAtomic required" }, 400);
    if (!eq(b.publicKey, o.a.sessionPublicKey)) return c.json({ error: "wrong_key", reason: "the session must be granted to this agent's public session key" }, 400);
    const bad = checkGrantedPermissions(b.permissions, registry, token);
    if (bad) return c.json({ error: "bad_permissions", reason: bad }, 400);
    // the grant must be on the account (a lagging RPC node may need a moment)
    let on = await hasKey(b.walletAddress, o.a.sessionPublicKey);
    for (let i = 0; !on && i < 6; i++) { await wait(d.retryDelayMs ?? 1500); on = await hasKey(b.walletAddress, o.a.sessionPublicKey); }
    if (!on) return c.json({ error: "not_granted", reason: "the account does not hold this session key" }, 409);
    o.a.session = { walletAddress: getAddress(b.walletAddress), publicKey: o.a.sessionPublicKey, expiry: b.expiry, permissions: b.permissions, capAtomic: b.capAtomic, grantTx: b.grantTx, grantedAt: new Date().toISOString() };
    await agents.save(o.a);
    return c.json({ ok: true, session: o.a.session });
  });

  app.delete("/brand/agents/:id/session", async (c) => {
    const o = await owned(c);
    if ("error" in o) return c.json({ error: o.error }, 403);
    const s = o.a.session;
    if (!s) return c.json({ ok: true, already: true });
    const tx = c.req.query("tx") as Hex | undefined;
    let on = await hasKey(s.walletAddress, s.publicKey);
    for (let i = 0; on && i < 6; i++) { await wait(d.retryDelayMs ?? 1500); on = await hasKey(s.walletAddress, s.publicKey); }
    if (on) return c.json({ error: "still_granted", reason: "the account still holds this session key: revoke it first" }, 409);
    o.a.revoked = [...(o.a.revoked ?? []), { publicKey: s.publicKey, at: new Date().toISOString(), tx }];
    delete o.a.session;
    await agents.save(o.a);
    return c.json({ ok: true });
  });

  app.post("/brand/agents/:id/render", async (c) => {
    const o = await owned(c);
    if ("error" in o) return c.json({ error: o.error }, 403);
    const { a } = o;
    const b = (await c.req.json().catch(() => ({}))) as { licenceId?: string | number; format?: string; prompt?: string; media?: string };
    const live = !!a.session && a.session.expiry * 1000 > Date.now();
    const exact = !live && a.payFrom === "self-key";
    const missing = !a.session && !exact ? "grant this agent an Altana session first" : !a.erc8004AgentId ? "link the agent's ERC-8004 identity first" : undefined;
    return streamSSE(c, async (stream) => {
      const send = (event: string, data: unknown) => stream.writeSSE({ event, data: JSON.stringify(data) });
      if (missing) { await send("done", { status: 0, body: { error: "not_ready", reason: missing } }); return; }
      try {
        const r = await runRender({
          endpoint, licenceId: String(b.licenceId ?? ""), format: String(b.format ?? "9:16"), prompt: String(b.prompt ?? ""),
          media: b.media === "video" ? "video" : "image",
          self: signerFor(a, agents.selfKey(a)), erc8004AgentId: a.erc8004AgentId,
          pay: exact
            ? { kind: "exact", account: privateKeyToAccount(agents.selfKey(a) as Hex), attributionCode: config.attributionCode }
            : { kind: "escrow", chain: config.chain, registry, session: sessionFromStored(a.session!, agents.sessionKey(a)) },
          fetch: d.selfFetch,
          onStep: (s: Step) => { void send("step", s); },
        });
        await send("done", { status: r.status, payTx: r.payTx, body: r.body });
      } catch (e) {
        await send("done", { status: 0, body: { error: "agent_error", reason: (e as Error).message.split("\n")[0]?.slice(0, 200) } });
      }
    });
  });

  /**
   * The account's receipts: paid by the account, its managed agents or their sessions, or by agents it runs
   * elsewhere (e.g. the CLI), linked by public on-chain identity only: a Self agent whose Self Agent ID NFT the account
   * holds, or the agentWallet of an ERC-8004 agent it owns. Also returns those linked identities.
   */
  async function linkedFor(who: Address) {
    const list = await agents.list(who);
    const payers = [who, ...list.map((a) => a.selfAddress), ...list.flatMap((a) => (a.session ? [a.session.walletAddress] : []))];
    const direct = new Set(payers.map((p) => p.toLowerCase()));
    const selfIds = new Map<string, Promise<string | undefined>>(); // payer → Self agent id held by the account
    const erc8004 = new Map<string, Promise<{ owner?: Address; wallet?: Address }>>();
    const linkedErc = new Map<string, Address>(); // ERC-8004 id → its agentWallet
    const linked = async (r: ReceiptRow) => {
      const p = r.payer.toLowerCase();
      if (direct.has(p)) return true;
      if (!selfIds.has(p)) selfIds.set(p, ledger.selfStatus(r.payer).then((s) => (eq(s.owner, who) ? s.selfAgentId : undefined)).catch(() => undefined));
      if (await selfIds.get(p)) return true;
      const id = (await d.store.get<{ erc8004AgentId?: string }>(`receipt:${r.renderHash.toLowerCase()}`))?.erc8004AgentId;
      if (!id || !/^[0-9]+$/.test(String(id))) return false;
      if (!erc8004.has(String(id))) erc8004.set(String(id), ledger.erc8004(BigInt(id)).catch(() => ({})));
      const e = await erc8004.get(String(id))!;
      if (!(eq(e.owner, who) && eq(e.wallet, r.payer))) return false;
      linkedErc.set(String(id), e.wallet!);
      return true;
    };
    const all = await ledger.allReceipts();
    const rows = (await Promise.all(all.map(async (r) => ((await linked(r)) ? r : undefined)))).filter((r): r is ReceiptRow => !!r);
    const self = new Map<string, Address>();
    for (const [payer, idp] of selfIds) { const id = await idp; if (id) self.set(id, getAddress(payer)); }
    return { rows, self, erc8004: linkedErc };
  }

  /**
   * Read-only status of setups the account made outside this browser (e.g. from the CLI), from public chain data:
   * its ERC-8004 agents and their agentWallet (balances), its Self agents (all of the same human, NFT held by the
   * account), and the last Altana session from the public deployment record, checked on-chain. No keys.
   */
  app.get("/brand/linked", async (c) => {
    const who = auth.verify(c.req.header("authorization"));
    if (!who) return c.json({ error: "login_required" }, 401);
    const { self, erc8004 } = await linkedFor(who);
    const selfAgents = new Map<string, { agentId: string; key?: Address }>();
    for (const [id, key] of self) {
      selfAgents.set(id, { agentId: id, key });
      for (const s of await ledger.selfSiblings(BigInt(id)).catch(() => [])) if (eq(s.owner, who) && !selfAgents.has(s.agentId)) selfAgents.set(s.agentId, { agentId: s.agentId });
    }
    const wallets = await Promise.all([...erc8004].map(async ([agentId, wallet]) => ({ agentId, wallet, balances: await ledger.balances(wallet).catch(() => undefined) })));
    const rec = d.altanaRecord;
    let session;
    if (rec?.wallet && wallets.some((w) => eq(w.wallet, rec.wallet))) {
      const revoked = rec.revokeTx ? await ledger.txTime(rec.revokeTx).catch(() => undefined) : undefined;
      session = { wallet: rec.wallet, capPerDay: rec.capPerDay, expiry: rec.expiry, grantTx: rec.grantTx, ...(revoked?.ok ? { revokeTx: rec.revokeTx, revokedAt: revoked.at } : {}) };
    }
    return c.json({
      erc8004: wallets, self: [...selfAgents.values()].sort((a, b) => Number(a.agentId) - Number(b.agentId)), session,
      registries: { erc8004: net.erc8004.identity, self: NETWORKS[config.selfChain].self.registry },
    });
  });

  /**
   * The licence's creator restores a receipt's image (e.g. from the machine that rendered it before hosting moved):
   * accepted only if keccak256(bytes) is the receipt's on-chain renderHash.
   */
  app.post("/brand/receipt-image", async (c) => {
    const who = auth.verify(c.req.header("authorization"));
    if (!who) return c.json({ error: "login_required" }, 401);
    if (!d.images) return c.json({ error: "images_off" }, 404);
    const b = (await c.req.json().catch(() => ({}))) as { renderHash?: string; base64?: string };
    if (!b.renderHash || !/^0x[0-9a-fA-F]{64}$/.test(b.renderHash) || !b.base64) return c.json({ error: "bad_request" }, 400);
    const found = await ledger.lookup(b.renderHash as Hex);
    if (!found || !eq(found.receipt.renderHash, b.renderHash)) return c.json({ error: "no_receipt" }, 404);
    if (!eq(found.receipt.creator, who)) return c.json({ error: "not_creator", reason: "only the licence's creator restores its images" }, 403);
    const bytes = new Uint8Array(Buffer.from(b.base64, "base64"));
    if (!bytes.length || bytes.length > 12_000_000) return c.json({ error: "bad_request", reason: "1 byte to 12 MB" }, 400);
    if (keccak256(bytes).toLowerCase() !== b.renderHash.toLowerCase()) return c.json({ error: "hash_mismatch", reason: "keccak256(bytes) is not the on-chain renderHash" }, 409);
    await d.images.put(BigInt(found.receipt.licenceId), b.renderHash, bytes);
    return c.json({ ok: true, receiptId: found.receipt.receiptId, licenceId: found.receipt.licenceId, bytes: bytes.length });
  });

  app.get("/brand/receipts", async (c) => {
    const who = auth.verify(c.req.header("authorization"));
    if (!who) return c.json({ error: "login_required" }, 401);
    const { rows } = await linkedFor(who);
    const out = await Promise.all(rows.map(async (r) => {
      const label = r.selfPaid || eq(r.creator, who) ? "self-paid" : "paid by brand";
      const off = await d.store.get<{ media?: string; contentLabel?: string; videoModel?: string }>(`receipt:${r.renderHash.toLowerCase()}`);
      const hash = r.renderHash.toLowerCase();
      const imageUrl = d.images && (await d.images.list(BigInt(r.licenceId))).includes(hash) ? await d.images.url(BigInt(r.licenceId), r.renderHash) : undefined;
      if (!off?.media || off.media === "image" || !d.videos) return { ...r, label, ...(imageUrl ? { imageUrl } : {}) };
      const listed = (await d.videos.list(BigInt(r.licenceId))).includes(r.renderHash.toLowerCase());
      return { ...r, label, media: off.media, contentLabel: off.contentLabel, videoModel: off.videoModel, videoUrl: listed ? await d.videos.url(BigInt(r.licenceId), r.renderHash) : undefined, imageUrl };
    }));
    return c.json({ receipts: out });
  });

  app.get("/creator/:address/licences", async (c) => {
    const address = c.req.param("address");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return c.json({ error: "bad_request" }, 400);
    const rows = await ledger.licencesOf(getAddress(address));
    const photos = d.media ? await Promise.all(rows.map((r) => d.media!.list(BigInt(r.id)).then((x) => x.length))) : rows.map(() => 0);
    return c.json({ licences: rows.map((r, i) => ({ ...r, photos: photos[i] })), token: { symbol: net.token.symbol, decimals: net.token.decimals } });
  });

  app.get("/verify/:q", async (c) => {
    const q = c.req.param("q") as Hex;
    if (!/^0x[0-9a-fA-F]{64}$/.test(q)) return c.json({ error: "bad_request", reason: "a 32-byte tx hash or renderHash" }, 400);
    const found = await ledger.lookup(q);
    if (!found) return c.json({ found: false }, 404);
    const offchain = await d.store.get<Record<string, unknown>>(`receipt:${found.receipt.renderHash.toLowerCase()}`);
    return c.json({
      found: true, ...found,
      service: offchain ? {
        label: offchain.label, renderer: offchain.renderer, scheme: offchain.scheme, paymentTx: offchain.paymentTx, renderCostUsd: offchain.renderCostUsd,
        media: offchain.media ?? "image", contentLabel: offchain.contentLabel, videoModel: offchain.videoModel, firstFrameHash: offchain.firstFrameHash, videoCostUsd: offchain.videoCostUsd,
      } : undefined,
    });
  });

  app.post("/anon/render", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { licenceId?: string | number; format?: string; prompt?: string };
    const steps: Step[] = [];
    const r = await runRender({
      endpoint, licenceId: String(b.licenceId ?? "1"), format: String(b.format ?? "9:16"), prompt: String(b.prompt ?? "a running club ad"),
      pay: { kind: "none" }, fetch: d.selfFetch, onStep: (s) => steps.push(s),
    });
    return c.json({ status: r.status, paymentRequiredIssued: !!r.paymentRequiredIssued, body: r.body, steps });
  });
}

export const MANAGED_NOTICE =
  "Your brand agent runs on the Faceprint service as a managed agent: its keys sit on the service. " +
  "It can only spend inside the Altana session you grant from your own wallet (USDC.approve + FaceprintRegistry.pay, up to your daily cap, until expiry), " +
  "and you can revoke that session at any time.";

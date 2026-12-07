"use client";
/**
 * The brand workspace: who the brand is, its numbers, "Set up once" (Altana wallet, agent identity, spending session),
 * a brief for the managed agent, and its receipts beside the agent's live activity.
 */
import { Fragment, useCallback, useEffect, useState } from "react";
import { formatEther, formatUnits, parseEther, parseUnits, type Address, type Hex } from "viem";
import { caip10, registrationRecord, toDataUri } from "@faceprint/chain/erc8004";
import { NETWORKS } from "@faceprint/chain/networks";
import { api, sse } from "../lib/api";
import { NET, REGISTRY, VIDEO_ENABLED, addrUrl, fmtToken, serviceEndpoint, short, txUrl } from "../lib/config";
import * as altana from "../lib/altana";
import { registerIdentity, sendCelo, setAgentWallet, transferToken } from "../lib/tx";
import { Steps, type Step } from "./Steps";
import { LabelledImage, LabelledVideo } from "./Media";
import { videoPrice } from "@faceprint/chain/dnl";
import { licenceState, useCreators } from "../lib/creators";
import { LicencePicker, licenceSummary, type Picked } from "./LicencePicker";

/** image formats in the brief, with their shape in words */
const IMAGE_FORMATS = [["9:16", "portrait"], ["1:1", "square"], ["16:9", "landscape"]] as const;

export const MANAGED_NOTICE =
  "Your brand agent runs on the Faceprint service as a managed agent: its keys sit on the service. It can only spend inside the Altana session you grant from your own wallet (USDC.approve + FaceprintRegistry.pay, up to your daily cap, until expiry), and you can revoke that session at any time.";

type Agent = {
  id: string; name: string; selfAddress: Address; sessionAddress: Address; sessionPublicKey: Hex; selfChain: string;
  selfAgentId?: string; erc8004AgentId?: string; seededFrom?: string; payFrom?: "self-key";
  session?: { walletAddress: Address; expiry: number; capAtomic: string; grantTx?: string };
  selfRegistration?: { url: string; expiresAt: string };
  status: { self: { verified: boolean; selfAgentId?: string }; erc8004: { owner?: Address; wallet?: Address }; budget?: { limit: string; spent: string }; sessionLive: boolean };
};
type Receipt = {
  receiptId: string; licenceId: string; amount: string; format: string; label: string; txHash: string; renderHash: string; scheme: string; payer: string;
  media?: string; contentLabel?: string; videoModel?: string; videoUrl?: string; imageUrl?: string;
};
type Brief = { licenceId: string; format: string; prompt: string; media?: "image" | "video" };
type Run = (n: string, fn: () => Promise<void>) => Promise<void>;
type Note = (n: { text: string; tx?: string }) => void;
type RenderResult = { status: number; body?: any; payTx?: string };

/** Setups the account made outside this browser (e.g. from the CLI), read from public chain data by the service. */
type Linked = {
  erc8004: { agentId: string; wallet: Address }[];
  self: { agentId: string; key?: Address }[];
  session?: { wallet: Address; capPerDay?: string; expiry?: string; grantTx?: string; revokeTx?: string; revokedAt?: string };
  registries: { erc8004: Address; self: Address };
};
const nftUrl = (registry: string, id: string) => `${NET.explorer}/token/${registry}/instance/${id}`;
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const SetPill = ({ ok, yes, no }: { ok: boolean; yes: string; no: string }) => <span className={`status ${ok ? "ok" : "amber"}`}>{ok ? yes : no}</span>;

export function BrandTab({ address, token }: { address: Address; token: string }) {
  const [agents, setAgents] = useState<Agent[]>();
  const [receipts, setReceipts] = useState<Receipt[]>();
  const [err, setErr] = useState<string>();
  const [adminKey, setAdminKey] = useState<Hex | null>(null);
  const [bal, setBal] = useState<{ celo: bigint; token: bigint }>();
  const [busy, setBusy] = useState<string>();
  const [note, setNote] = useState<{ text: string; tx?: string }>();
  const [steps, setSteps] = useState<Step[]>([]);
  const [result, setResult] = useState<RenderResult>();
  const [rendering, setRendering] = useState(false);
  const [linked, setLinked] = useState<Linked>();

  useEffect(() => { setAdminKey(altana.storedAdminKey(address)); }, [address]);
  // the Altana wallet: from the admin key in this browser, else the one the agent's live session pays from (an
  // address is enough to show it and its balance; only granting or revoking needs the key)
  const wallet: Address | undefined = adminKey
    ? altana.walletAddressOf(adminKey)
    : agents?.[0]?.session?.walletAddress ?? agents?.[0]?.status.erc8004.wallet ?? linked?.erc8004[0]?.wallet;

  const load = useCallback(async () => {
    try {
      setAgents((await api<{ agents: Agent[] }>("/brand/agents", { token })).agents);
      setReceipts((await api<{ receipts: Receipt[] }>("/brand/receipts", { token })).receipts);
    } catch (e) { setErr((e as Error).message); }
    setLinked(await api<Linked>("/brand/linked", { token }).catch(() => undefined));
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  const loadBal = useCallback(async () => { if (wallet) setBal(await altana.balances(wallet)); }, [wallet]);
  useEffect(() => { void loadBal(); }, [loadBal]);

  const run: Run = async (name, fn) => {
    setErr(undefined); setBusy(name);
    try { await fn(); } catch (e) { setErr((e as Error).message.split("\n")[0]); }
    setBusy(undefined);
  };

  const lastRunKey = `faceprint:last-run:${address.toLowerCase()}`;
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(lastRunKey) ?? "null") as { steps: Step[]; result: RenderResult } | null;
      if (saved) { setSteps(saved.steps); setResult(saved.result); }
    } catch { /* ignore a bad entry */ }
  }, [lastRunKey]);

  const render = async (agent: Agent, body: Brief) => {
    setRendering(true); setSteps([]); setResult(undefined);
    const got: Step[] = [];
    let done: RenderResult | undefined;
    try {
      await sse(`/brand/agents/${agent.id}/render`, body, token, (ev, d) => {
        if (ev === "step") { got.push(d); setSteps((s) => [...s, d]); }
        if (ev === "done") { done = d; setResult(d); }
      });
    } catch (e) { done = { status: 0, body: { error: (e as Error).message } }; setResult(done); }
    setRendering(false);
    // the last run survives a reload; the image bytes are left out (the receipt below has a private link to them)
    try {
      const slim = done && { ...done, body: done.body && { ...done.body, image: undefined, video: undefined } };
      localStorage.setItem(lastRunKey, JSON.stringify({ steps: got, result: slim }));
    } catch { /* storage full or off: the activity just won't survive a reload */ }
    void load(); void loadBal();
  };

  const agent = agents?.[0];
  const budget = agent?.status.budget;
  const live = !!(agent?.session && agent.status.sessionLive);
  // linked on-chain (set up from the CLI): shown read-only when this browser has no managed agent
  const ln = !agent && linked && (linked.erc8004.length || linked.self.length) ? linked : undefined;
  const lastSession = ln?.session;
  const linkedWallet = !adminKey && !agent && !!ln?.erc8004.length && wallet === ln.erc8004[0]!.wallet;
  const done: [boolean, boolean, boolean] = [
    !!bal && bal.token > 0n,
    (!!agent && agent.status.self.verified && !!agent.erc8004AgentId) || (!!ln?.erc8004.length && !!ln.self.length),
    live || !!lastSession,
  ];
  const n = done.filter(Boolean).length;

  return (
    <div className="stack" data-testid="brand-tab">
      <section className="surface profile" aria-label="Your brand workspace">
        <div className="bigav" aria-hidden="true">{address.slice(2, 3).toUpperCase()}</div>
        <div className="body">
          <div>
            <span className="eyebrow">Brand workspace</span>
            <h1>{short(address)}</h1>
            <p className="sub">Your agent{agent ? ` (${agent.name})` : ""} proves a human with Self, pays per render from your Altana wallet inside the session you granted, and every render gets an on-chain receipt.</p>
          </div>
          <div className="chips">
            <span className="chip violet">Altana: {bal ? `${Number(formatUnits(bal.token, NET.token.decimals)).toFixed(2)} ${NET.token.symbol}` : "—"}</span>
            {agent && (agent.status.self.verified ? <span className="chip lime">✓ Self agent #{agent.status.self.selfAgentId}</span> : <span className="chip">Self: not registered</span>)}
            {agent?.erc8004AgentId && <span className="chip sky">ERC-8004 #{agent.erc8004AgentId}</span>}
            {agent && (live ? <span className="chip sky">Up to {fmtToken(agent.session!.capAtomic)} a day</span> : <span className="chip">No spending session</span>)}
            {ln?.self.map((s) => <span key={s.agentId} className="chip lime">✓ Self agent #{s.agentId}</span>)}
            {ln?.erc8004.map((e) => <span key={e.agentId} className="chip sky">ERC-8004 #{e.agentId}</span>)}
            {lastSession?.revokedAt && <span className="chip">Session revoked</span>}
            <a className="chip" href={addrUrl(REGISTRY)} target="_blank" rel="noreferrer">The registry ↗</a>
          </div>
        </div>
      </section>

      <section className="stats" aria-label="Your numbers">
        <div className="stat accent"><span className="k">Spent today</span><span className="v">{budget ? fmtToken(budget.spent) : "—"}</span><span className="n">{budget ? `of ${fmtToken(budget.limit)} daily cap` : "no live session"}</span></div>
        <div className="stat"><span className="k">Altana balance</span><span className="v">{bal ? Number(formatUnits(bal.token, NET.token.decimals)).toFixed(2) : "—"}</span><span className="n">{bal ? `${NET.token.symbol} · ${Number(formatEther(bal.celo)).toFixed(3)} CELO for fees` : "no wallet in this browser"}</span></div>
        <div className="stat"><span className="k">Daily cap</span><span className="v">{live ? Number(formatUnits(BigInt(agent!.session!.capAtomic), NET.token.decimals)).toFixed(2) : lastSession?.capPerDay ?? "—"}</span><span className="n">{live ? `${NET.token.symbol}, enforced by the account` : lastSession?.capPerDay ? `${NET.token.symbol} a day · last session` : "grant a session"}</span></div>
        <div className="stat"><span className="k">Session ends</span><span className="v">{live ? new Date(agent!.session!.expiry * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : lastSession?.revokedAt ? "Revoked" : "—"}</span><span className="n">{live ? new Date(agent!.session!.expiry * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : lastSession?.revokedAt ? when(lastSession.revokedAt) : "no live session"}</span></div>
        <div className="stat"><span className="k">Receipts</span><span className="v">{receipts ? receipts.length : "—"}</span><span className="n">verifiable on-chain</span></div>
      </section>

      {note && <div className="okbar" data-testid="brand-note">{note.text} {note.tx && <a href={txUrl(note.tx)} target="_blank" rel="noreferrer">Transaction ↗</a>}</div>}
      {err && <div className="errbox" data-testid="brand-error">{err}</div>}

      <section className="setup on-dark" aria-label="Set up once">
        <div className="hd">
          <h2>Set up once</h2>
          <span className="prog" aria-label={`${n} of 3 done`}>{n} of 3 <span style={{ display: "flex", gap: 4 }}>{done.map((d, i) => <i key={i} className={d ? "on" : ""} />)}</span></span>
        </div>
        <div className="cards">
          <WalletCard address={address} adminKey={adminKey} setAdminKey={setAdminKey} wallet={wallet} bal={bal} busy={busy} run={run} loadBal={loadBal} setNote={setNote} ok={done[0]} linkedNote={linkedWallet ? `Linked on-chain: the agentWallet of ERC-8004 #${ln!.erc8004[0]!.agentId} (created from the CLI). Admin key not in this browser.` : undefined} />
          <section className="setcard" aria-label="Agent identity">
            <div className="hd"><h3>2 · Agent identity</h3><SetPill ok={done[1]} yes={ln ? "Linked" : "Verified"} no="To do" /></div>
            {!agents ? <p className="small muted">Loading…</p> : !agent && ln ? (
              <>
                <dl className="kv small" data-testid="linked-identity">
                  {ln.erc8004.map((e) => <Fragment key={e.agentId}><dt>ERC-8004</dt><dd><a href={nftUrl(ln.registries.erc8004, e.agentId)} target="_blank" rel="noreferrer">#{e.agentId} ↗</a> · pays from <a className="mono" href={addrUrl(e.wallet)} target="_blank" rel="noreferrer">{short(e.wallet)}</a></dd></Fragment>)}
                  {ln.self.map((s) => <Fragment key={s.agentId}><dt>Self agent</dt><dd><a href={nftUrl(ln.registries.self, s.agentId)} target="_blank" rel="noreferrer">#{s.agentId} ↗</a>{s.key && <> · key <a className="mono" href={addrUrl(s.key)} target="_blank" rel="noreferrer">{short(s.key)}</a></>}</dd></Fragment>)}
                </dl>
                <p className="tiny muted">Linked on-chain: you own these identities. The agent runs from the CLI, so its keys are not on this service.</p>
              </>
            ) : !agent ? (
              <>
                <p className="small muted">Create the agent that buys renders for you. Its keys are generated and sealed on the service.</p>
                <button type="button" className="btn k-ink sm" data-testid="create-agent" disabled={!!busy} onClick={() => run("agent", async () => { await api("/brand/agents", { method: "POST", token, body: JSON.stringify({ name: "brand agent" }) }); await load(); })}>Create managed agent</button>
              </>
            ) : (
              <AgentIdentity agent={agent} owner={address} token={token} adminKey={adminKey} wallet={wallet} busy={busy} run={run} reload={load} setNote={setNote} />
            )}
          </section>
          <section className="setcard" aria-label="Spending session">
            <div className="hd"><h3>3 · Spending session</h3><SetPill ok={live} yes="Live" no="To do" /></div>
            {agent ? <SessionCard agent={agent} token={token} adminKey={adminKey} busy={busy} run={run} reload={load} setNote={setNote} /> : lastSession ? (
              <>
                <dl className="kv small" data-testid="linked-session">
                  <dt>Cap</dt><dd>{lastSession.capPerDay} {NET.token.symbol} a day</dd>
                  <dt>Status</dt><dd>{lastSession.revokedAt ? <>revoked {when(lastSession.revokedAt)}, tx <a className="mono" href={txUrl(lastSession.revokeTx!)} target="_blank" rel="noreferrer">{short(lastSession.revokeTx)} ↗</a></> : "granted"}</dd>
                  {lastSession.grantTx && <><dt>Granted</dt><dd><a className="mono" href={txUrl(lastSession.grantTx)} target="_blank" rel="noreferrer">{short(lastSession.grantTx)} ↗</a></dd></>}
                </dl>
                <p className="tiny muted">Last session of the linked Altana wallet, from the public deployment record and checked on-chain.</p>
              </>
            ) : <p className="small muted">Create the agent first.</p>}
          </section>
        </div>
      </section>

      {agent && <BriefPanel busy={rendering} onRun={(b) => render(agent, b)} exact={!live && agent.payFrom === "self-key"} />}

      <div className="gridmain">
        <div className="stack">
          <section className="surface lg" aria-label="Renders and receipts">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h2>Renders and receipts</h2>
              {receipts && <span className="small muted">{receipts.filter((r) => r.label !== "self-paid").length} paid by brand · {receipts.filter((r) => r.label === "self-paid").length} self-paid</span>}
            </div>
            <p className="small muted">Paid by your account (Altana wallet, agent, or you). Renders of your own licences show as self-paid.</p>
            {!receipts ? <p className="muted">Loading…</p> : !receipts.length ? <p className="muted">No renders yet. Brief your agent above.</p> : (
              <div className="tiles" data-testid="receipts">
                {receipts.map((r) => (
                  <article className="tile" key={r.receiptId}>
                    <div className="top"><b>Receipt #{r.receiptId}</b><span className={`status ${r.label === "self-paid" ? "amber" : "ok"}`}>{r.label}</span></div>
                    {r.videoUrl
                      ? <LabelledVideo src={r.videoUrl} label={r.contentLabel} poster={r.imageUrl} testId={`receipt-video-${r.receiptId}`} />
                      : r.imageUrl && <LabelledImage src={r.imageUrl} alt={`Render for receipt #${r.receiptId}, licence #${r.licenceId}`} testId={`receipt-image-${r.receiptId}`} />}
                    <span className="amt">{fmtToken(r.amount)}</span>
                    <dl className="facts">
                      <div><dt>Licence</dt><dd>#{r.licenceId}</dd></div>
                      <div><dt>Format</dt><dd>{r.media === "video" ? `video ${r.format}` : r.media === "motion-preview" ? "motion preview" : r.format}</dd></div>
                      <div><dt>Paid by</dt><dd>{r.scheme === "exact" ? "x402" : "escrow"}</dd></div>
                    </dl>
                    <span className="acts">
                      <a className="k-quiet" href={`/verify?q=${r.renderHash}`}>Verify</a>
                      <a className="k-quiet" href={txUrl(r.txHash)} target="_blank" rel="noreferrer">Settle ↗</a>
                    </span>
                  </article>
                ))}
              </div>
            )}
          </section>
          <AnonBot />
        </div>
        <Activity steps={steps} result={result} busy={rendering} receipts={receipts} />
      </div>
    </div>
  );
}

function WalletCard(p: {
  address: Address; adminKey: Hex | null; setAdminKey: (k: Hex) => void; wallet?: Address; bal?: { celo: bigint; token: bigint };
  busy?: string; run: Run; loadBal: () => Promise<void>; setNote: Note; ok: boolean; linkedNote?: string;
}) {
  const { address, adminKey, setAdminKey, wallet, bal, busy, run, loadBal, setNote } = p;
  return (
    <section className="setcard" aria-label="Altana wallet">
      <div className="hd"><h3>1 · Altana wallet</h3><SetPill ok={p.ok} yes="Funded" no={wallet ? "Fund it" : "To do"} /></div>
      {!wallet ? (
        <>
          <p className="small muted">Holds your ad budget. Its admin key is generated in this browser and never sent to the service. Back it up.</p>
          <span className="row">
            <button type="button" className="btn k-ink sm" data-testid="create-altana" onClick={() => setAdminKey(altana.newAdminKey(address))}>Create Altana wallet</button>
            <ImportKey onImport={(k) => { altana.importAdminKey(address, k); setAdminKey(k as Hex); }} />
          </span>
        </>
      ) : (
        <>
          <dl className="kv small">
            <dt>Address</dt><dd className="mono" data-testid="altana-address"><a href={addrUrl(wallet!)} target="_blank" rel="noreferrer">{wallet}</a></dd>
            {p.linkedNote && <><dt>Status</dt><dd className="small" data-testid="altana-linked">{p.linkedNote}</dd></>}
            <dt>Balance</dt><dd data-testid="altana-balance">{bal ? `${formatUnits(bal.token, NET.token.decimals)} ${NET.token.symbol} · ${Number(formatEther(bal.celo)).toFixed(3)} CELO` : "…"}</dd>
          </dl>
          <p className="tiny muted">{NET.token.symbol} pays for renders; CELO pays relay fees ({NET.chainId === 42220
            ? "measured on mainnet: about 10.8 for the first session grant, which registers the key, then about 0.13 per paid render"
            : "about 0.42 per session grant, 0.19 per paid render on Sepolia"}).</p>
          <span className="row">
            <button type="button" className="k-quiet" disabled={!!busy} onClick={() => run("fund-usdc", async () => { const r = await transferToken(wallet!, parseUnits("0.1", NET.token.decimals)); setNote({ text: `Sent 0.1 ${NET.token.symbol} to the Altana wallet.`, tx: r.hash }); await loadBal(); })}>+ 0.1 {NET.token.symbol}</button>
            <button type="button" className="k-quiet" disabled={!!busy} onClick={() => run("fund-celo", async () => { const r = await sendCelo(wallet!, parseEther("0.5")); setNote({ text: "Sent 0.5 CELO to the Altana wallet.", tx: r.hash }); await loadBal(); })}>+ 0.5 CELO</button>
            <button type="button" className="k-quiet" onClick={() => void loadBal()}>Refresh</button>
          </span>
          {!adminKey && (
            <>
              {!p.linkedNote && <p className="tiny muted" data-testid="altana-no-key">
                Its admin key isn&apos;t in this browser. The agent keeps paying with its own session key, only inside the
                session this wallet granted. Import the admin key here to grant a new session or revoke this one.
              </p>}
              <ImportKey onImport={(k) => { altana.importAdminKey(address, k); setAdminKey(k as Hex); }} />
            </>
          )}
        </>
      )}
    </section>
  );
}

function ImportKey({ onImport }: { onImport: (k: string) => void }) {
  const [show, setShow] = useState(false);
  const [k, setK] = useState("");
  if (!show) return <button type="button" className="k-quiet" onClick={() => setShow(true)}>Import key</button>;
  return (
    <span className="row" style={{ width: "100%" }}>
      <input type="password" placeholder="0x… admin key" value={k} onChange={(e) => setK(e.target.value)} />
      <button type="button" className="btn k-outline sm" onClick={() => { try { onImport(k); setK(""); } catch (e) { alert((e as Error).message); } }}>Import</button>
    </span>
  );
}

function AgentIdentity(p: { agent: Agent; owner: Address; token: string; adminKey: Hex | null; wallet?: Address; busy?: string; run: Run; reload: () => Promise<void>; setNote: Note }) {
  const { agent, token, adminKey, wallet, run, reload, setNote } = p;
  const [qr, setQr] = useState<{ url: string; expiresAt: string }>();
  const selfOk = agent.status.self.verified;
  const net = agent.selfChain === "celo" ? "mainnet" : "Sepolia";

  useEffect(() => {
    if (!qr || selfOk) return;
    const t = setInterval(async () => { const s = await api<{ verified: boolean }>(`/brand/agents/${agent.id}/self`, { token }).catch(() => ({ verified: false })); if (s.verified) { setQr(undefined); await reload(); } }, 5000);
    return () => clearInterval(t);
  }, [qr, selfOk, agent.id, token, reload]);

  return (
    <div className="stack" style={{ gap: 10 }} data-testid="agent-card">
      <p className="small">{agent.name}{agent.seededFrom ? <span className="muted"> · adopted from the {agent.seededFrom}</span> : null}</p>
      <div className="li" style={{ padding: 10 }}>
        <span className="main">
          <span className="t">Self Agent ID {selfOk ? <span className="status ok">verified</span> : <span className="status wait">pending</span>}</span>
          {selfOk
            ? <span className="d small" data-testid="self-status">Self agent #{agent.status.self.selfAgentId} on Celo {net}: adult human, OFAC check, linked to {short(p.owner)}</span>
            : <span className="d small">Prove a real adult is behind this agent: scan with the Self app (passport or ID).</span>}
          {qr && !selfOk && (
            <span data-testid="self-qr" style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
              <img className="qr" src={qr.url} alt="Self registration QR" />
              <span className="tiny muted">Waiting for the registration on-chain… valid until {new Date(qr.expiresAt).toLocaleTimeString()}. <a href={qr.url} target="_blank" rel="noreferrer">Open ↗</a></span>
            </span>
          )}
        </span>
        {!selfOk && !qr && <button type="button" className="btn k-ink sm" data-testid="self-register" disabled={!!p.busy} onClick={() => run("self", async () => setQr(await api(`/brand/agents/${agent.id}/self`, { method: "POST", token })))}>Register</button>}
      </div>
      <div className="li" style={{ padding: 10 }}>
        <span className="main">
          <span className="t">ERC-8004 {agent.erc8004AgentId ? <span className="status ok">#{agent.erc8004AgentId}</span> : <span className="status">none</span>}</span>
          {agent.erc8004AgentId ? (
            <span className="d small" data-testid="erc8004-status">
              #{agent.erc8004AgentId} · owner {short(agent.status.erc8004.owner)}, pays from {agent.status.erc8004.wallet ? <span className="mono">{short(agent.status.erc8004.wallet)}</span> : "no agent wallet"}
              {wallet && agent.status.erc8004.wallet && agent.status.erc8004.wallet.toLowerCase() !== wallet.toLowerCase() && " (differs from this browser's Altana wallet)"}
            </span>
          ) : (
            <span className="d small">Your wallet registers the identity, then sets the Altana wallet it pays from (two transactions).{!adminKey && " Create the Altana wallet first."}</span>
          )}
        </span>
        {!agent.erc8004AgentId && (
          <button type="button" className="btn k-ink sm" disabled={!adminKey || !!p.busy} onClick={() => run("erc8004", async () => {
            const selfNet = agent.selfChain === "celo" ? "celo" : "celoSepolia";
            const uri = toDataUri(registrationRecord({
              name: agent.name, description: "Faceprint brand agent (managed): buys licensed renders", services: [{ name: "faceprint", endpoint: serviceEndpoint("/render") }], x402Support: true, active: true,
              registrations: agent.status.self.selfAgentId ? [{ agentId: Number(agent.status.self.selfAgentId), agentRegistry: caip10(NETWORKS[selfNet].chainId, NETWORKS[selfNet].self.registry) }] : [],
            }));
            const r = await registerIdentity(uri, p.owner);
            const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
            const sig = await altana.signAgentWallet(adminKey!, r.agentId, p.owner, deadline);
            const w = await setAgentWallet(r.agentId, wallet!, deadline, sig);
            await api(`/brand/agents/${agent.id}/erc8004`, { method: "POST", token, body: JSON.stringify({ agentId: r.agentId.toString() }) });
            setNote({ text: `ERC-8004 agent #${r.agentId} registered; agent wallet set to your Altana wallet.`, tx: w.hash });
            await reload();
          })}>Register</button>
        )}
      </div>
    </div>
  );
}

function SessionCard(p: { agent: Agent; token: string; adminKey: Hex | null; busy?: string; run: Run; reload: () => Promise<void>; setNote: Note }) {
  const { agent, token, adminKey, run, reload, setNote } = p;
  const [cap, setCap] = useState("0.03");
  const [hours, setHours] = useState(48);
  const [quote, setQuote] = useState<string>();
  const grantInput = () => ({ adminKey: adminKey!, sessionAddress: agent.sessionAddress, sessionPublicKey: agent.sessionPublicKey, capAtomic: parseUnits(cap, NET.token.decimals), hours });
  const budget = agent.status.budget;
  const live = agent.session && agent.status.sessionLive;

  return (
    <>
      {live ? (
        <div className="stack" style={{ gap: 10 }} data-testid="session-live">
          <p className="small">
            From <span className="mono">{short(agent.session!.walletAddress)}</span>, cap {fmtToken(agent.session!.capAtomic)}/day, until {new Date(agent.session!.expiry * 1000).toLocaleString()}.
            Allowlist: {NET.token.symbol}.approve + FaceprintRegistry.pay.
          </p>
          <div className="rule" data-testid="budget"><span>Budget used today</span><b>{budget ? `${fmtToken(budget.spent)} of ${fmtToken(budget.limit)}` : "unknown"}</b></div>
          <span className="row">
            <button type="button" className="btn k-danger sm" data-testid="revoke-session" disabled={!adminKey || !!p.busy} onClick={() => run("revoke", async () => {
              const tx = await altana.revoke(adminKey!, agent.sessionPublicKey);
              await api(`/brand/agents/${agent.id}/session${tx ? `?tx=${tx}` : ""}`, { method: "DELETE", token });
              setNote({ text: "Session revoked: the agent can no longer spend.", tx });
              await reload();
            })}>{p.busy === "revoke" ? "Revoking…" : "Revoke session"}</button>
            <button type="button" className="k-quiet" data-testid="quote-revoke" disabled={!adminKey} onClick={() => run("q", async () => setQuote(`Revoke costs about ${Number(formatEther(await altana.quoteRevoke(adminKey!, agent.sessionPublicKey))).toFixed(3)} CELO from the Altana wallet`))}>Quote revoke</button>
          </span>
          {!adminKey && <p className="tiny muted">Revoking needs this wallet&apos;s admin key in this browser.</p>}
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          <p className="small muted">Let the agent spend from your Altana wallet: only {NET.token.symbol}.approve + FaceprintRegistry.pay, up to a daily cap, until expiry.</p>
          <div className="fgrid two">
            <label className="f">Daily cap ({NET.token.symbol})<input data-testid="session-cap" value={cap} onChange={(e) => setCap(e.target.value)} /></label>
            <label className="f">Hours<input type="number" min={1} max={720} value={hours} onChange={(e) => setHours(Number(e.target.value))} /></label>
          </div>
          <span className="row">
            <button type="button" className="btn k-ink sm" data-testid="grant-session" disabled={!adminKey || !!p.busy} onClick={() => run("grant", async () => {
              const g = await altana.grant(grantInput());
              await api(`/brand/agents/${agent.id}/session`, { method: "POST", token, body: JSON.stringify({ ...g.stored, capAtomic: parseUnits(cap, NET.token.decimals).toString(), grantTx: g.grantTx }) });
              setNote({ text: "Session granted.", tx: g.grantTx });
              await reload();
            })}>{p.busy === "grant" ? "Granting…" : "Grant session"}</button>
            <button type="button" className="k-quiet" data-testid="quote-grant" disabled={!adminKey} onClick={() => run("q", async () => setQuote(`Grant costs about ${Number(formatEther(await altana.quoteGrant(grantInput()))).toFixed(3)} CELO from the Altana wallet`))}>Quote</button>
          </span>
        </div>
      )}
      {quote && <p className="tiny muted" data-testid="quote">{quote}</p>}
    </>
  );
}

export const DEMO_IMAGE_BRIEF = "9:16 ad: the creator running along a riverside path at sunrise, motion, bright morning light, tagline 'Run your city'";
export const DEMO_VIDEO_BRIEF = `${DEMO_IMAGE_BRIEF}. Video: the runner keeps running toward the camera along the river, steady stride, 4 seconds`;

function BriefPanel({ busy, onRun, exact }: { busy: boolean; onRun: (b: Brief) => void; exact?: boolean }) {
  const [picked, setPicked] = useState<Picked>();
  const [format, setFormat] = useState("9:16");
  const { entries } = useCreators();
  // /creators links here with ?licence=<id>: preselect it if it is active; else the featured creator (listed first)
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("licence");
    const e = entries?.find((x) => x.licences.some((l) => l.id === id));
    const l = e?.licences.find((x) => x.id === id);
    if (e && l && licenceState(l) === "active") setPicked({ profile: e.profile, licence: l });
    else if (!id) { const f = entries?.find((x) => x.active); if (f?.active) setPicked({ profile: f.profile, licence: f.active }); }
  }, [entries]);
  const [prompt, setPrompt] = useState(DEMO_IMAGE_BRIEF);
  const lic = picked?.licence;
  const licence = lic?.id ?? "";
  const pick = (p: Picked) => {
    setPicked(p);
    if (!p.licence.formats.includes(format) && !(format === "video" && p.licence.video?.allowed)) setFormat(p.licence.formats[0] ?? "9:16");
  };
  const video = format === "video";
  const videoOk = !!lic?.video?.allowed;
  const pickFormat = (f: string) => {
    setFormat(f);
    if (f === "video" && prompt === DEMO_IMAGE_BRIEF) setPrompt(DEMO_VIDEO_BRIEF);
    if (f !== "video" && prompt === DEMO_VIDEO_BRIEF) setPrompt(DEMO_IMAGE_BRIEF);
  };
  return (
    <section id="brief" className="limepanel" aria-label="Brief your agent">
      <div>
        <h2>Brief your agent</h2>
        <p className="lead">{exact
          ? "Your agent signs with its Self ID, gets a 402, pays with x402 exact from its own key, and receives the ad with an on-chain receipt."
          : "Your agent signs with its Self ID, gets a 402, pays from your Altana wallet inside the session, and receives the ad with an on-chain receipt."}</p>
      </div>
      <div className="fgroup">
        <span className="row" style={{ justifyContent: "space-between" }}>Choose a creator&apos;s licence <a className="small" href="/creators">All creators →</a></span>
        <LicencePicker entries={entries} picked={licence} onPick={pick} />
      </div>
      {picked
        ? <p className="licsum" data-testid="licence-summary">{licenceSummary(picked)}</p>
        : <p className="small" data-testid="licence-summary-empty">Choose a licence above: the creator&apos;s standing terms decide what your agent may make and what it pays.</p>}
      <label className="f">Brief<textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="e.g. Sunrise run along the river for a local running club" /></label>
      <div className="fgrid two" style={{ maxWidth: 520 }}>
        <label className="f">Format<select data-testid="render-format" value={format} onChange={(e) => pickFormat(e.target.value)}>
          <optgroup label="Image">
            {IMAGE_FORMATS.map(([f, shape]) => (
              <option key={f} value={f} disabled={!!lic && !lic.formats.includes(f)}>
                Image · {shape} {f}{lic ? (lic.formats.includes(f) ? ` · ${fmtToken(lic.pricePerRender)}` : " · not in this licence") : ""}
              </option>
            ))}
          </optgroup>
          {VIDEO_ENABLED && <optgroup label="Video">
            <option value="video" disabled={!!lic && !videoOk}>
              Video · portrait 9:16, 4 s{lic?.video?.allowed ? ` · ${fmtToken(videoPrice(BigInt(lic.pricePerRender), lic.video.multiplier).toString())} (image price ×${lic.video.multiplier})` : lic ? " · not allowed by this licence" : ""}
            </option>
          </optgroup>}
        </select></label>
      </div>
      {lic && <span className="small" data-testid="render-price">{video
        ? videoOk ? `Video: ${fmtToken(videoPrice(BigInt(lic.pricePerRender), lic.video!.multiplier).toString())} = ${fmtToken(lic.pricePerRender)} × ${lic.video!.multiplier}. The licensed image is rendered first and becomes the clip's first frame. If the video model refuses, nothing is charged and a motion preview is offered at the image price.` : "This licence does not allow video."
        : `Image: ${fmtToken(lic.pricePerRender)} per render.`}</span>}
      <span className="row" style={{ gap: 12 }}>
        <button type="button" className="btn k-ink lg" data-testid="request-render" disabled={busy || !licence || (video && !!lic && !videoOk)} onClick={() => onRun(video ? { licenceId: licence, format: "9:16", prompt, media: "video" } : { licenceId: licence, format, prompt })}>{busy ? "Your agent is working…" : video ? "Request video" : "Request render"}</button>
        <span className="small" style={{ color: "rgba(18,19,22,.7)" }} data-testid="pay-note">{exact
          ? "Paid with x402 exact from the agent's own USDT (no Altana session); refused if the brief breaks the creator's terms."
          : <>Paid only inside your session&apos;s daily cap; refused if the brief breaks the creator&apos;s terms.</>}</span>
      </span>
    </section>
  );
}

function Activity({ steps, result, busy, receipts }: { steps: Step[]; result?: RenderResult; busy: boolean; receipts?: Receipt[] }) {
  const rc = result?.body?.receipt;
  // after a reload the run comes from this browser's storage without its media: use the receipt's fresh private links
  const fresh = rc && receipts?.find((r) => r.renderHash.toLowerCase() === String(rc.renderHash).toLowerCase());
  const img = result?.body?.image as { mime: string; base64: string } | undefined;
  const imgSrc = img ? `data:${img.mime};base64,${img.base64}` : fresh?.imageUrl;
  const live = result?.body?.video as { url: string; label: string } | undefined;
  const vid = live ?? (fresh?.videoUrl ? { url: fresh.videoUrl, label: fresh.contentLabel ?? "AI-generated · licensed likeness" } : undefined);
  const started = steps.length > 0 || !!result;
  return (
    <section className="inkpanel" aria-label="Agent activity">
      <h2>Agent activity</h2>
      {!started ? (
        <p className="small muted">The agent&apos;s steps show here live: Self check → 402 quote → pay from your Altana wallet → render → receipt on-chain, or refused with the reason.</p>
      ) : (
        <>
          <span className="small muted">{busy ? "Working…" : result?.status === 200 ? "Render delivered" : "Render stopped"}</span>
          <Steps steps={steps} />
        </>
      )}
      {result && result.status !== 200 && <div className="errbox" data-testid="render-error">{result.body?.reason ?? result.body?.statement ?? result.body?.error ?? `status ${result.status}`}</div>}
      {rc && (
        <div className="stack" style={{ gap: 12 }} data-testid="render-result">
          {vid ? <LabelledVideo src={vid.url} label={vid.label} poster={fresh?.imageUrl} testId="render-video" />
            : imgSrc && <LabelledImage src={imgSrc} alt={`Render under licence #${rc.licenceId}`} testId="render-image" />}
          <dl className="kv">
            <dt>Label</dt><dd><span className="status lime" data-testid="render-label">{rc.label}</span></dd>
            <dt>Amount</dt><dd>{fmtToken(rc.amount)}</dd>
            <dt>Renderer</dt><dd>{rc.renderer}{rc.renderCostUsd ? ` · $${rc.renderCostUsd}` : ""}</dd>
            {rc.media && rc.media !== "image" && <><dt>Video</dt><dd data-testid="render-media">{rc.media === "motion-preview" ? "motion preview, not AI video" : rc.videoModel}{rc.videoCostUsd ? ` · $${rc.videoCostUsd}` : ""}</dd></>}
            <dt>Pay tx</dt><dd className="mono">{result!.payTx ? <a href={txUrl(result!.payTx)} target="_blank" rel="noreferrer">{short(result!.payTx)}</a> : "—"}</dd>
            <dt>Settle tx</dt><dd className="mono"><a href={txUrl(rc.txHash)} target="_blank" rel="noreferrer">{short(rc.txHash)}</a></dd>
            <dt>renderHash</dt><dd className="mono"><a href={`/verify?q=${rc.renderHash}`}>{short(rc.renderHash)}</a></dd>
          </dl>
        </div>
      )}
    </section>
  );
}

/** Shows the refusal: an agent without a Self Agent ID never gets a 402. */
export function AnonBot() {
  const [r, setR] = useState<any>();
  const [busy, setBusy] = useState(false);
  return (
    <section className="surface lg" aria-label="Try as an anonymous bot">
      <span className="eyebrow">Try it</span>
      <h2>Ask as an anonymous bot</h2>
      <p className="small muted">A scraper with no Self Agent ID asks for a render of licence #4. It is refused before any price is quoted.</p>
      <span className="row">
        <button type="button" className="btn k-ink" data-testid="anon" disabled={busy} onClick={async () => {
          setBusy(true);
          setR(await api("/anon/render", { method: "POST", body: JSON.stringify({ licenceId: 4, format: "9:16", prompt: "running club ad" }) }).catch((e) => ({ error: (e as Error).message })));
          setBusy(false);
        }}>{busy ? "Trying…" : "Try as anonymous bot"}</button>
      </span>
      {r && (
        <div className="stack" style={{ gap: 10 }} data-testid="anon-result">
          <Steps steps={r.steps ?? []} only={["self", "quote"]} />
          <p className="small"><span className="status bad">refused {r.status}</span> {r.body?.error}: {r.body?.reason} · <strong>{r.paymentRequiredIssued ? "a 402 was issued" : "no 402 issued, nothing to pay"}</strong></p>
        </div>
      )}
    </section>
  );
}

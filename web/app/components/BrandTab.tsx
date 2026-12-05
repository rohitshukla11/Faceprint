"use client";
import { useCallback, useEffect, useState } from "react";
import { formatEther, formatUnits, parseEther, parseUnits, type Address, type Hex } from "viem";
import { caip10, registrationRecord, toDataUri } from "@faceprint/chain/erc8004";
import { NETWORKS } from "@faceprint/chain/networks";
import { api, sse } from "../lib/api";
import { NET, SERVICE_URL, addrUrl, fmtToken, short, txUrl } from "../lib/config";
import * as altana from "../lib/altana";
import { registerIdentity, sendCelo, setAgentWallet, transferToken } from "../lib/tx";
import { Steps, type Step } from "./Steps";

export const MANAGED_NOTICE =
  "Your brand agent runs on the Faceprint service as a managed agent: its keys sit on the service. It can only spend inside the Altana session you grant from your own wallet (USDC.approve + FaceprintRegistry.pay, up to your daily cap, until expiry), and you can revoke that session at any time.";

type Agent = {
  id: string; name: string; selfAddress: Address; sessionAddress: Address; sessionPublicKey: Hex; selfChain: string;
  selfAgentId?: string; erc8004AgentId?: string; seededFrom?: string;
  session?: { walletAddress: Address; expiry: number; capAtomic: string; grantTx?: string };
  selfRegistration?: { url: string; expiresAt: string };
  status: { self: { verified: boolean; selfAgentId?: string }; erc8004: { owner?: Address; wallet?: Address }; budget?: { limit: string; spent: string }; sessionLive: boolean };
};
type Receipt = { receiptId: string; licenceId: string; amount: string; format: string; label: string; txHash: string; renderHash: string; scheme: string; payer: string };
type Run = (n: string, fn: () => Promise<void>) => Promise<void>;
type Note = (n: { text: string; tx?: string }) => void;

export function BrandTab({ address, token }: { address: Address; token?: string }) {
  const [agents, setAgents] = useState<Agent[]>();
  const [receipts, setReceipts] = useState<Receipt[]>();
  const [err, setErr] = useState<string>();
  const [adminKey, setAdminKey] = useState<Hex | null>(null);
  const [bal, setBal] = useState<{ celo: bigint; token: bigint }>();
  const [busy, setBusy] = useState<string>();
  const [note, setNote] = useState<{ text: string; tx?: string }>();

  useEffect(() => { setAdminKey(altana.storedAdminKey(address)); }, [address]);
  const wallet = adminKey ? altana.walletAddressOf(adminKey) : undefined;

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setAgents((await api<{ agents: Agent[] }>("/brand/agents", { token })).agents);
      setReceipts((await api<{ receipts: Receipt[] }>("/brand/receipts", { token })).receipts);
    } catch (e) { setErr((e as Error).message); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  const loadBal = useCallback(async () => { if (wallet) setBal(await altana.balances(wallet)); }, [wallet]);
  useEffect(() => { void loadBal(); }, [loadBal]);

  const run: Run = async (name, fn) => {
    setErr(undefined); setBusy(name);
    try { await fn(); } catch (e) { setErr((e as Error).message.split("\n")[0]); }
    setBusy(undefined);
  };

  if (!token) return (
    <div className="panel-lime" data-testid="brand-tab">
      <h2>Your brand workspace</h2>
      <div className="inner"><p style={{ margin: 0 }}>Sign in (one signature, no transaction) to manage your brand agent.</p></div>
    </div>
  );
  const agent = agents?.[0];
  const budget = agent?.status.budget;
  const live = !!(agent?.session && agent.status.sessionLive);

  return (
    <div data-testid="brand-tab">
      <div className="card">
        <div className="profile">
          <div className="mark lime">B</div>
          <div>
            <div className="eyebrow">Brand workspace</div>
            <h1 className="title">{agent ? agent.name : "Your brand agent"}</h1>
            <p className="sub" style={{ margin: "6px 0 0" }}>Your agent buys licensed renders on your behalf: it proves a human with Self, pays per render from your Altana wallet, and every render gets an on-chain receipt.</p>
            <div className="chips">
              <span className="chip">Managed agent</span>
              {agent && (agent.status.self.verified ? <span className="chip ok">✓ Self agent #{agent.status.self.selfAgentId}</span> : <span className="chip wait">Self: not registered</span>)}
              {agent && (agent.erc8004AgentId ? <span className="chip sky">ERC-8004 #{agent.erc8004AgentId}</span> : <span className="chip wait">ERC-8004: none</span>)}
              {agent && (live ? <span className="chip lime">● Session live</span> : <span className="chip bad">Session off</span>)}
            </div>
          </div>
        </div>
      </div>

      <div className="notice" data-testid="managed-notice"><strong>Managed agent.</strong> {MANAGED_NOTICE}</div>

      <div className="stats">
        <div className="stat dark"><div className="k">Budget used today</div><div className="v">{budget ? fmtToken(budget.spent) : "—"}</div><div className="s">{budget ? `of ${fmtToken(budget.limit)} daily cap` : "no live session"}</div></div>
        <div className="stat"><div className="k">Altana balance</div><div className="v">{bal ? `${Number(formatUnits(bal.token, NET.token.decimals)).toFixed(2)} ${NET.token.symbol}` : "—"}</div><div className="s">{bal ? `${Number(formatEther(bal.celo)).toFixed(3)} CELO for fees` : "no wallet in this browser"}</div></div>
        <div className="stat"><div className="k">Session ends</div><div className="v">{live ? new Date(agent!.session!.expiry * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—"}</div><div className="s">{live ? new Date(agent!.session!.expiry * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "grant one below"}</div></div>
        <div className="stat"><div className="k">Receipts</div><div className="v">{receipts ? receipts.length : "…"}</div><div className="s">verifiable on-chain</div></div>
      </div>

      {note && <div className="notice plain" data-testid="brand-note">{note.text} {note.tx && <a href={txUrl(note.tx)} target="_blank" rel="noreferrer">view tx ↗</a>}</div>}
      {err && <p className="err" data-testid="brand-error">{err}</p>}

      {agent && <RenderPanel agent={agent} token={token} onDone={() => { void load(); void loadBal(); }} />}

      <div className="cols" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="eyebrow">Step 1</div>
          <h2>Altana wallet</h2>
          <p className="sub">Holds your ad budget. Its admin key is generated in this browser and stays here (never sent to the service). Back it up.</p>
          {!adminKey ? (
            <div className="row">
              <button className="btn" data-testid="create-altana" onClick={() => setAdminKey(altana.newAdminKey(address))}>Create Altana wallet</button>
              <ImportKey onImport={(k) => { altana.importAdminKey(address, k); setAdminKey(k as Hex); }} />
            </div>
          ) : (
            <>
              <dl className="kv">
                <dt>Address</dt><dd className="mono" data-testid="altana-address"><a href={addrUrl(wallet!)} target="_blank" rel="noreferrer">{wallet}</a></dd>
                <dt>Balance</dt><dd data-testid="altana-balance">{bal ? `${formatUnits(bal.token, NET.token.decimals)} ${NET.token.symbol} · ${Number(formatEther(bal.celo)).toFixed(3)} CELO` : "…"}</dd>
              </dl>
              <p className="sub" style={{ margin: "12px 0 10px" }}>
                Fund it with {NET.token.symbol} (pays for renders) and CELO (relay fees: about 0.42 CELO per session grant, 0.19 per paid render on Sepolia).
              </p>
              <div className="row">
                <button className="btn secondary sm" disabled={!!busy} onClick={() => run("fund-usdc", async () => { const r = await transferToken(wallet!, parseUnits("0.1", NET.token.decimals)); setNote({ text: `Sent 0.1 ${NET.token.symbol} to the Altana wallet.`, tx: r.hash }); await loadBal(); })}>Send 0.1 {NET.token.symbol}</button>
                <button className="btn secondary sm" disabled={!!busy} onClick={() => run("fund-celo", async () => { const r = await sendCelo(wallet!, parseEther("0.5")); setNote({ text: "Sent 0.5 CELO to the Altana wallet.", tx: r.hash }); await loadBal(); })}>Send 0.5 CELO</button>
                <button className="btn secondary sm" onClick={() => void loadBal()}>Refresh</button>
              </div>
            </>
          )}
        </div>

        <div className="card">
          <div className="eyebrow">Step 2</div>
          <h2>Agent identity</h2>
          {!agents ? <p className="muted">Loading…</p> : !agent ? (
            <>
              <p className="sub">Create the agent that will buy renders for you. Its keys are generated and sealed on the service.</p>
              <button className="btn" data-testid="create-agent" disabled={!!busy} onClick={() => run("agent", async () => { await api("/brand/agents", { method: "POST", token, body: JSON.stringify({ name: "brand agent" }) }); await load(); })}>Create managed agent</button>
            </>
          ) : (
            <AgentIdentity agent={agent} owner={address} token={token} adminKey={adminKey} wallet={wallet} busy={busy} run={run} reload={load} setNote={setNote} />
          )}
        </div>
      </div>

      {agent && <SessionCard agent={agent} token={token} adminKey={adminKey} busy={busy} run={run} reload={load} setNote={setNote} />}

      <div className="card">
        <h2>Renders and receipts</h2>
        <p className="sub">Paid by your account (Altana wallet, agent, or you). Renders of your own licences show as self-paid.</p>
        {!receipts ? <p className="muted">Loading…</p> : !receipts.length ? <p className="muted">No renders yet.</p> : (
          <div className="tiles" data-testid="receipts">
            {receipts.map((r) => (
              <div className="tile" key={r.receiptId}>
                <div className="top">
                  <a href={`/verify?q=${r.renderHash}`} style={{ fontWeight: 600, textDecoration: "none" }}>Receipt #{r.receiptId}</a>
                  <span className={`chip ${r.label === "self-paid" ? "amber" : "ok"}`}>{r.label}</span>
                </div>
                <div className="amt">{fmtToken(r.amount)}</div>
                <div className="meta">Licence #{r.licenceId} · {r.format} · {r.scheme === "exact" ? "x402 exact" : "escrow"}</div>
                <a className="mono" href={txUrl(r.txHash)} target="_blank" rel="noreferrer">settle {short(r.txHash)} ↗</a>
              </div>
            ))}
          </div>
        )}
      </div>

      <AnonBot />
    </div>
  );
}

function ImportKey({ onImport }: { onImport: (k: string) => void }) {
  const [show, setShow] = useState(false);
  const [k, setK] = useState("");
  if (!show) return <button className="btn secondary" onClick={() => setShow(true)}>Import existing key</button>;
  return (
    <span className="row">
      <input type="password" placeholder="0x… admin key" value={k} onChange={(e) => setK(e.target.value)} style={{ width: 260 }} />
      <button className="btn secondary" onClick={() => { try { onImport(k); setK(""); } catch (e) { alert((e as Error).message); } }}>Import</button>
    </span>
  );
}

function AgentIdentity(p: {
  agent: Agent; owner: Address; token: string; adminKey: Hex | null; wallet?: Address; busy?: string; run: Run; reload: () => Promise<void>; setNote: Note;
}) {
  const { agent, token, adminKey, wallet, run, reload, setNote } = p;
  const [qr, setQr] = useState<{ url: string; expiresAt: string }>();
  const selfOk = agent.status.self.verified;
  const net = agent.selfChain === "celo" ? "mainnet" : "Sepolia";

  // poll Self registration while the QR is shown
  useEffect(() => {
    if (!qr || selfOk) return;
    const t = setInterval(async () => { const s = await api<{ verified: boolean }>(`/brand/agents/${agent.id}/self`, { token }).catch(() => ({ verified: false })); if (s.verified) { setQr(undefined); await reload(); } }, 5000);
    return () => clearInterval(t);
  }, [qr, selfOk, agent.id, token, reload]);

  return (
    <div data-testid="agent-card">
      <dl className="kv">
        <dt>Agent</dt><dd>{agent.name}{agent.seededFrom ? <span className="muted"> · adopted from the {agent.seededFrom}</span> : null}</dd>
        <dt>Self key</dt><dd className="mono">{short(agent.selfAddress)}</dd>
        <dt>Session key</dt><dd className="mono">{short(agent.sessionAddress)} <span className="muted">(only the public part leaves the service)</span></dd>
      </dl>

      <div className="list" style={{ marginTop: 14 }}>
        <div className="item">
          <div className="main">
            <div className="t">Self Agent ID {selfOk ? <span className="chip ok">verified</span> : <span className="chip wait">pending</span>}</div>
            {selfOk ? (
              <div className="d" data-testid="self-status">Self agent #{agent.status.self.selfAgentId} on Celo {net}: adult human, OFAC check, linked to {short(p.owner)}</div>
            ) : (
              <div className="d">Prove a real adult is behind this agent: scan with the Self app (passport or ID). Celo {net}.</div>
            )}
            {qr && !selfOk && (
              <div className="row" style={{ alignItems: "flex-start", marginTop: 10 }} data-testid="self-qr">
                <img className="qr" src={qr.url} alt="Self registration QR" />
                <div className="muted" style={{ maxWidth: 260, fontSize: 13 }}>
                  <p>Scan this with the Self app. Waiting for the registration on-chain… (valid until {new Date(qr.expiresAt).toLocaleTimeString()})</p>
                  <p><a href={qr.url} target="_blank" rel="noreferrer">Open the QR in a new tab ↗</a></p>
                </div>
              </div>
            )}
          </div>
          {!selfOk && !qr && <button className="btn sm" data-testid="self-register" disabled={!!p.busy} onClick={() => run("self", async () => setQr(await api(`/brand/agents/${agent.id}/self`, { method: "POST", token })))}>Register with Self</button>}
        </div>

        <div className="item">
          <div className="main">
            <div className="t">ERC-8004 identity {agent.erc8004AgentId ? <span className="chip ok">#{agent.erc8004AgentId}</span> : <span className="chip wait">none</span>}</div>
            {agent.erc8004AgentId ? (
              <div className="d" data-testid="erc8004-status">
                #{agent.erc8004AgentId} · owner {short(agent.status.erc8004.owner)}, pays from {agent.status.erc8004.wallet ? <span className="mono">{short(agent.status.erc8004.wallet)}</span> : <span className="chip amber">no agent wallet</span>}
                {wallet && agent.status.erc8004.wallet && agent.status.erc8004.wallet.toLowerCase() !== wallet.toLowerCase() && <span className="chip amber"> differs from this browser&apos;s Altana wallet</span>}
              </div>
            ) : (
              <div className="d">Your wallet registers the agent&apos;s identity, then sets your Altana wallet as the wallet it pays from (two transactions).{!adminKey && " Create the Altana wallet first."}</div>
            )}
          </div>
          {!agent.erc8004AgentId && (
            <button className="btn sm" disabled={!adminKey || !!p.busy} onClick={() => run("erc8004", async () => {
              const selfNet = agent.selfChain === "celo" ? "celo" : "celoSepolia";
              const uri = toDataUri(registrationRecord({
                name: agent.name, description: "Faceprint brand agent (managed): buys licensed renders", services: [{ name: "faceprint", endpoint: `${SERVICE_URL}/render` }], x402Support: true, active: true,
                registrations: agent.status.self.selfAgentId ? [{ agentId: Number(agent.status.self.selfAgentId), agentRegistry: caip10(NETWORKS[selfNet].chainId, NETWORKS[selfNet].self.registry) }] : [],
              }));
              const r = await registerIdentity(uri, p.owner);
              const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
              const sig = await altana.signAgentWallet(adminKey!, r.agentId, p.owner, deadline);
              const w = await setAgentWallet(r.agentId, wallet!, deadline, sig);
              await api(`/brand/agents/${agent.id}/erc8004`, { method: "POST", token, body: JSON.stringify({ agentId: r.agentId.toString() }) });
              setNote({ text: `ERC-8004 agent #${r.agentId} registered; agent wallet set to your Altana wallet.`, tx: w.hash });
              await reload();
            })}>Register identity</button>
          )}
        </div>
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
    <div className={live ? "card dark" : "panel-lime"}>
      <div className="eyebrow">Step 3</div>
      <h2>Spending session</h2>
      {live ? (
        <div data-testid="session-live">
          <p className="sub">
            <span className="chip lime">● live</span> from <span className="mono">{short(agent.session!.walletAddress)}</span>, cap {fmtToken(agent.session!.capAtomic)}/day, until {new Date(agent.session!.expiry * 1000).toLocaleString()}.
            Allowlist: {NET.token.symbol}.approve + FaceprintRegistry.pay.
          </p>
          <p data-testid="budget">Budget used today: <strong>{budget ? `${fmtToken(budget.spent)} of ${fmtToken(budget.limit)}` : "unknown"}</strong></p>
          <div className="row">
            <button className="btn danger" data-testid="revoke-session" disabled={!adminKey || !!p.busy} onClick={() => run("revoke", async () => {
              const tx = await altana.revoke(adminKey!, agent.sessionPublicKey);
              await api(`/brand/agents/${agent.id}/session${tx ? `?tx=${tx}` : ""}`, { method: "DELETE", token });
              setNote({ text: "Session revoked: the agent can no longer spend.", tx });
              await reload();
            })}>{p.busy === "revoke" ? "Revoking…" : "Revoke session"}</button>
            <button className="btn ghost-dark" data-testid="quote-revoke" disabled={!adminKey} onClick={() => run("q", async () => setQuote(`Revoke costs about ${Number(formatEther(await altana.quoteRevoke(adminKey!, agent.sessionPublicKey))).toFixed(3)} CELO from the Altana wallet`))}>Quote revoke</button>
            {!adminKey && <span className="muted">Revoking needs this wallet&apos;s admin key in this browser.</span>}
          </div>
        </div>
      ) : (
        <>
          <p className="sub">Let the agent spend from your Altana wallet: only {NET.token.symbol}.approve + FaceprintRegistry.pay, up to a daily cap, until expiry.</p>
          <div className="inner">
            <div className="grid">
              <label>Daily cap ({NET.token.symbol})<input data-testid="session-cap" value={cap} onChange={(e) => setCap(e.target.value)} /></label>
              <label>Expires in (hours)<input type="number" min={1} max={720} value={hours} onChange={(e) => setHours(Number(e.target.value))} /></label>
            </div>
            <div className="row" style={{ marginTop: 14 }}>
              <button className="btn secondary" data-testid="quote-grant" disabled={!adminKey} onClick={() => run("q", async () => setQuote(`Grant costs about ${Number(formatEther(await altana.quoteGrant(grantInput()))).toFixed(3)} CELO from the Altana wallet`))}>Quote</button>
              <button className="btn" data-testid="grant-session" disabled={!adminKey || !!p.busy} onClick={() => run("grant", async () => {
                const g = await altana.grant(grantInput());
                await api(`/brand/agents/${agent.id}/session`, { method: "POST", token, body: JSON.stringify({ ...g.stored, capAtomic: parseUnits(cap, NET.token.decimals).toString(), grantTx: g.grantTx }) });
                setNote({ text: "Session granted.", tx: g.grantTx });
                await reload();
              })}>{p.busy === "grant" ? "Granting…" : "Grant session"}</button>
              {!adminKey && <span className="muted">Create the Altana wallet first.</span>}
            </div>
          </div>
        </>
      )}
      {quote && <p className="muted" data-testid="quote" style={{ marginTop: 12 }}>{quote}</p>}
    </div>
  );
}

function RenderPanel({ agent, token, onDone }: { agent: Agent; token: string; onDone: () => void }) {
  const [licence, setLicence] = useState("");
  const [format, setFormat] = useState("9:16");
  const [prompt, setPrompt] = useState("Vertical social ad for a neighbourhood cafe: the model holds a fresh flat white at the counter, morning light, warm tones, space for a headline at the top");
  const [steps, setSteps] = useState<Step[]>([]);
  const [result, setResult] = useState<any>();
  const [busy, setBusy] = useState(false);

  const go = async () => {
    setBusy(true); setSteps([]); setResult(undefined);
    try {
      await sse(`/brand/agents/${agent.id}/render`, { licenceId: licence, format, prompt }, token, (ev, d) => {
        if (ev === "step") setSteps((s) => [...s, d]);
        if (ev === "done") setResult(d);
      });
    } catch (e) { setResult({ status: 0, body: { error: (e as Error).message } }); }
    setBusy(false);
    onDone();
  };
  const rc = result?.body?.receipt;
  const img = result?.body?.image;
  const started = steps.length > 0 || !!result;

  return (
    <>
      <div className="panel-lime">
        <h2>Brief your agent</h2>
        <p className="sub">Your agent signs with its Self ID, gets a 402, pays from your Altana wallet inside the session, and receives the ad with an on-chain receipt.</p>
        <div className="inner">
          <div className="grid">
            <label>Licence #<input data-testid="render-licence" value={licence} onChange={(e) => setLicence(e.target.value)} placeholder="e.g. 4" /></label>
            <label>Format<select value={format} onChange={(e) => setFormat(e.target.value)}><option>9:16</option><option>1:1</option><option>16:9</option></select></label>
          </div>
          <label style={{ marginTop: 14 }}>Brief<textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} /></label>
          <div className="row" style={{ marginTop: 14 }}>
            <button className="btn" data-testid="request-render" disabled={busy || !licence} onClick={go}>{busy ? "Working…" : "Request render"}</button>
          </div>
        </div>
      </div>

      {started && (
        <div className="card dark">
          <div className="eyebrow">Agent activity</div>
          <h2>{busy ? "Your agent is working…" : result?.status === 200 ? "Render delivered" : "Render stopped"}</h2>
          <Steps steps={steps} />
          {result && result.status !== 200 && <p className="err" data-testid="render-error">{result.body?.reason ?? result.body?.statement ?? result.body?.error ?? `status ${result.status}`}</p>}
          {rc && (
            <div className="row" style={{ alignItems: "flex-start", gap: 20, marginTop: 16 }} data-testid="render-result">
              {img && <img className="render" src={`data:${img.mime};base64,${img.base64}`} alt="render (synthetic)" />}
              <dl className="kv">
                <dt>Label</dt><dd><span className="chip lime" data-testid="render-label">{rc.label}</span></dd>
                <dt>Amount</dt><dd>{fmtToken(rc.amount)}</dd>
                <dt>Renderer</dt><dd>{rc.renderer}{rc.renderCostUsd ? ` · $${rc.renderCostUsd}` : ""}</dd>
                <dt>Pay tx</dt><dd className="mono">{result.payTx ? <a href={txUrl(result.payTx)} target="_blank" rel="noreferrer">{short(result.payTx)}</a> : "—"}</dd>
                <dt>Settle tx</dt><dd className="mono"><a href={txUrl(rc.txHash)} target="_blank" rel="noreferrer">{short(rc.txHash)}</a></dd>
                <dt>renderHash</dt><dd className="mono"><a href={`/verify?q=${rc.renderHash}`}>{short(rc.renderHash)}</a></dd>
              </dl>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** Shows the refusal: an agent without a Self Agent ID never gets a 402. */
export function AnonBot() {
  const [r, setR] = useState<any>();
  const [busy, setBusy] = useState(false);
  return (
    <div className="card dark">
      <div className="eyebrow">Try it</div>
      <h2>Ask as an anonymous bot</h2>
      <p className="sub">A scraper with no Self Agent ID asks for a render of licence #4. It is refused before any price is quoted.</p>
      <button className="btn lime" data-testid="anon" disabled={busy} onClick={async () => {
        setBusy(true);
        setR(await api("/anon/render", { method: "POST", body: JSON.stringify({ licenceId: 4, format: "9:16", prompt: "cafe ad" }) }).catch((e) => ({ error: (e as Error).message })));
        setBusy(false);
      }}>{busy ? "Trying…" : "Try as anonymous bot"}</button>
      {r && (
        <div data-testid="anon-result" style={{ marginTop: 14 }}>
          <Steps steps={r.steps ?? []} only={["self", "quote"]} />
          <p><span className="chip bad">refused {r.status}</span> {r.body?.error}: {r.body?.reason} · <strong>{r.paymentRequiredIssued ? "a 402 was issued" : "no 402 issued, nothing to pay"}</strong></p>
        </div>
      )}
    </div>
  );
}

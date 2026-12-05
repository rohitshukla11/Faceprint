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

  const run = async (name: string, fn: () => Promise<void>) => {
    setErr(undefined); setBusy(name);
    try { await fn(); } catch (e) { setErr((e as Error).message.split("\n")[0]); }
    setBusy(undefined);
  };

  if (!token) return <div className="card" data-testid="brand-tab"><p>Sign in to manage your brand agent.</p></div>;
  const agent = agents?.[0];

  return (
    <div data-testid="brand-tab">
      <div className="notice" data-testid="managed-notice"><strong>Managed agent.</strong> {MANAGED_NOTICE}</div>
      {note && <div className="notice" data-testid="brand-note">{note.text} {note.tx && <a href={txUrl(note.tx)} target="_blank" rel="noreferrer">view tx</a>}</div>}
      {err && <p className="err" data-testid="brand-error">{err}</p>}

      {/* 1. Altana wallet */}
      <div className="card">
        <h2>1 · Altana wallet</h2>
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
            <h3>Funding</h3>
            <p className="sub" style={{ marginBottom: 8 }}>
              Send {NET.token.symbol} (pays for renders) and CELO (relay fees: about 0.42 CELO per session grant, 0.19 per paid render on Sepolia) to the address above from your own wallet, or use these buttons.
            </p>
            <div className="row">
              <button className="btn secondary" disabled={!!busy} onClick={() => run("fund-usdc", async () => { const r = await transferToken(wallet!, parseUnits("0.1", NET.token.decimals)); setNote({ text: `Sent 0.1 ${NET.token.symbol} to the Altana wallet.`, tx: r.hash }); await loadBal(); })}>Send 0.1 {NET.token.symbol}</button>
              <button className="btn secondary" disabled={!!busy} onClick={() => run("fund-celo", async () => { const r = await sendCelo(wallet!, parseEther("0.5")); setNote({ text: "Sent 0.5 CELO to the Altana wallet.", tx: r.hash }); await loadBal(); })}>Send 0.5 CELO</button>
              <button className="btn secondary" onClick={() => void loadBal()}>Refresh</button>
            </div>
          </>
        )}
      </div>

      {/* 2. Agent */}
      <div className="card">
        <h2>2 · Brand agent</h2>
        {!agents ? <p className="muted">Loading…</p> : !agent ? (
          <button className="btn" data-testid="create-agent" disabled={!!busy} onClick={() => run("agent", async () => { await api("/brand/agents", { method: "POST", token, body: JSON.stringify({ name: "brand agent" }) }); await load(); })}>Create managed agent</button>
        ) : (
          <AgentCard agent={agent} owner={address} token={token} adminKey={adminKey} wallet={wallet} busy={busy} run={run} reload={load} setNote={setNote} />
        )}
      </div>

      {/* 3. Render */}
      {agent && <RenderPanel agent={agent} token={token} onDone={() => { void load(); void loadBal(); }} />}

      {/* 4. Receipts */}
      <div className="card">
        <h2>Renders and receipts</h2>
        <p className="sub">Paid by your account (Altana wallet, agent, or you). Your own licences show as self-paid.</p>
        {!receipts ? <p className="muted">Loading…</p> : !receipts.length ? <p className="muted">No renders yet.</p> : (
          <table data-testid="receipts">
            <thead><tr><th>Receipt</th><th>Licence</th><th>Amount</th><th>Format</th><th>Label</th><th>Settle tx</th></tr></thead>
            <tbody>
              {receipts.map((r) => (
                <tr key={r.receiptId}>
                  <td><a href={`/verify?q=${r.renderHash}`}>#{r.receiptId}</a></td>
                  <td>#{r.licenceId}</td>
                  <td>{fmtToken(r.amount)}</td>
                  <td>{r.format}</td>
                  <td><span className={`badge ${r.label === "self-paid" ? "warn" : "ok"}`}>{r.label}</span></td>
                  <td className="mono"><a href={txUrl(r.txHash)} target="_blank" rel="noreferrer">{short(r.txHash)}</a></td>
                </tr>
              ))}
            </tbody>
          </table>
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

function AgentCard(p: {
  agent: Agent; owner: Address; token: string; adminKey: Hex | null; wallet?: Address; busy?: string;
  run: (n: string, fn: () => Promise<void>) => Promise<void>; reload: () => Promise<void>; setNote: (n: { text: string; tx?: string }) => void;
}) {
  const { agent, token, adminKey, wallet, run, reload, setNote } = p;
  const [qr, setQr] = useState<{ url: string; expiresAt: string }>();
  const [cap, setCap] = useState("0.03");
  const [hours, setHours] = useState(48);
  const [quote, setQuote] = useState<string>();
  const selfOk = agent.status.self.verified;

  // poll Self registration while the QR is shown
  useEffect(() => {
    if (!qr || selfOk) return;
    const t = setInterval(async () => { const s = await api<{ verified: boolean }>(`/brand/agents/${agent.id}/self`, { token }).catch(() => ({ verified: false })); if (s.verified) { setQr(undefined); await reload(); } }, 5000);
    return () => clearInterval(t);
  }, [qr, selfOk, agent.id, token, reload]);

  const grantInput = () => ({ adminKey: adminKey!, sessionAddress: agent.sessionAddress, sessionPublicKey: agent.sessionPublicKey, capAtomic: parseUnits(cap, NET.token.decimals), hours });
  const budget = agent.status.budget;

  return (
    <div data-testid="agent-card">
      <dl className="kv">
        <dt>Agent</dt><dd>{agent.name}{agent.seededFrom ? <span className="muted"> · adopted from the {agent.seededFrom}</span> : null}</dd>
        <dt>Self key</dt><dd className="mono">{agent.selfAddress}</dd>
        <dt>Session key</dt><dd className="mono">{agent.sessionAddress} <span className="muted">(public part only leaves the service)</span></dd>
      </dl>

      <h3>Self Agent ID</h3>
      {selfOk ? (
        <p data-testid="self-status"><span className="badge ok">verified</span> Self agent #{agent.status.self.selfAgentId} on Celo {agent.selfChain === "celo" ? "mainnet" : "Sepolia"}: adult human, OFAC check, linked to {short(p.owner)}</p>
      ) : (
        <div>
          <p className="sub">Prove a real adult is behind this agent: scan with the Self app (passport or ID). Celo {agent.selfChain === "celo" ? "mainnet" : "Sepolia"}.</p>
          {!qr ? (
            <button className="btn" data-testid="self-register" disabled={!!p.busy} onClick={() => run("self", async () => setQr(await api(`/brand/agents/${agent.id}/self`, { method: "POST", token })))}>Register with Self</button>
          ) : (
            <div className="row" style={{ alignItems: "flex-start" }} data-testid="self-qr">
              <img className="qr" src={qr.url} alt="Self registration QR" />
              <div className="muted" style={{ maxWidth: 360 }}>
                <p>Scan this with the Self app. Waiting for the registration on-chain… (valid until {new Date(qr.expiresAt).toLocaleTimeString()})</p>
                <p><a href={qr.url} target="_blank" rel="noreferrer">Open the QR in a new tab</a></p>
              </div>
            </div>
          )}
        </div>
      )}

      <h3>ERC-8004 identity</h3>
      {agent.erc8004AgentId ? (
        <p data-testid="erc8004-status">
          <span className="badge ok">#{agent.erc8004AgentId}</span> owner {short(agent.status.erc8004.owner)}, pays from {agent.status.erc8004.wallet ? <span className="mono">{short(agent.status.erc8004.wallet)}</span> : <span className="badge warn">no agent wallet</span>}
          {wallet && agent.status.erc8004.wallet && agent.status.erc8004.wallet.toLowerCase() !== wallet.toLowerCase() && <span className="badge warn"> differs from this browser's Altana wallet</span>}
        </p>
      ) : (
        <div>
          <p className="sub">Your wallet registers the agent's identity, then sets your Altana wallet as the wallet it pays from (two transactions).</p>
          <button className="btn" disabled={!adminKey || !!p.busy} onClick={() => run("erc8004", async () => {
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
          {!adminKey && <span className="muted"> Create the Altana wallet first.</span>}
        </div>
      )}

      <h3>Spending session</h3>
      {agent.session && agent.status.sessionLive ? (
        <div data-testid="session-live">
          <p>
            <span className="badge ok">live</span> from <span className="mono">{short(agent.session.walletAddress)}</span>, cap {fmtToken(agent.session.capAtomic)}/day, until {new Date(agent.session.expiry * 1000).toLocaleString()}.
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
            <button className="btn secondary" data-testid="quote-revoke" disabled={!adminKey} onClick={() => run("q", async () => setQuote(`Revoke costs about ${Number(formatEther(await altana.quoteRevoke(adminKey!, agent.sessionPublicKey))).toFixed(3)} CELO from the Altana wallet`))}>Quote revoke</button>
            {!adminKey && <span className="muted">Revoking needs this wallet's admin key in this browser.</span>}
          </div>
        </div>
      ) : (
        <div>
          <p className="sub">Let the agent spend from your Altana wallet: only {NET.token.symbol}.approve + FaceprintRegistry.pay, up to a daily cap, until expiry.</p>
          <div className="grid">
            <label>Daily cap ({NET.token.symbol})<input data-testid="session-cap" value={cap} onChange={(e) => setCap(e.target.value)} /></label>
            <label>Expires in (hours)<input type="number" min={1} max={720} value={hours} onChange={(e) => setHours(Number(e.target.value))} /></label>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn secondary" data-testid="quote-grant" disabled={!adminKey} onClick={() => run("q", async () => setQuote(`Grant costs about ${Number(formatEther(await altana.quoteGrant(grantInput()))).toFixed(3)} CELO from the Altana wallet`))}>Quote</button>
            <button className="btn" data-testid="grant-session" disabled={!adminKey || !!p.busy} onClick={() => run("grant", async () => {
              const g = await altana.grant(grantInput());
              await api(`/brand/agents/${agent.id}/session`, { method: "POST", token, body: JSON.stringify({ ...g.stored, capAtomic: parseUnits(cap, NET.token.decimals).toString(), grantTx: g.grantTx }) });
              setNote({ text: "Session granted.", tx: g.grantTx });
              await reload();
            })}>{p.busy === "grant" ? "Granting…" : "Grant session"}</button>
          </div>
        </div>
      )}
      {quote && <p className="muted" data-testid="quote">{quote}</p>}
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

  return (
    <div className="card">
      <h2>3 · Request a render</h2>
      <p className="sub">Your managed agent signs with its Self ID, gets a 402, pays from your Altana wallet inside the session, and receives the image with an on-chain receipt.</p>
      <div className="grid">
        <label>Licence #<input data-testid="render-licence" value={licence} onChange={(e) => setLicence(e.target.value)} placeholder="e.g. 4" /></label>
        <label>Format<select value={format} onChange={(e) => setFormat(e.target.value)}><option>9:16</option><option>1:1</option><option>16:9</option></select></label>
      </div>
      <label style={{ marginTop: 8 }}>Prompt<textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} /></label>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn" data-testid="request-render" disabled={busy || !licence} onClick={go}>{busy ? "Working…" : "Request render"}</button>
      </div>
      {(steps.length > 0 || result) && <Steps steps={steps} />}
      {result && result.status !== 200 && <p className="err" data-testid="render-error">{result.body?.reason ?? result.body?.statement ?? result.body?.error ?? `status ${result.status}`}</p>}
      {rc && (
        <div className="row" style={{ alignItems: "flex-start", gap: 16 }} data-testid="render-result">
          {img && <img className="render" src={`data:${img.mime};base64,${img.base64}`} alt="render (synthetic)" />}
          <dl className="kv">
            <dt>Label</dt><dd><span className="badge ok" data-testid="render-label">{rc.label}</span></dd>
            <dt>Amount</dt><dd>{fmtToken(rc.amount)}</dd>
            <dt>Renderer</dt><dd>{rc.renderer}{rc.renderCostUsd ? ` · $${rc.renderCostUsd}` : ""}</dd>
            <dt>Pay tx</dt><dd className="mono">{result.payTx ? <a href={txUrl(result.payTx)} target="_blank" rel="noreferrer">{short(result.payTx)}</a> : "—"}</dd>
            <dt>Settle tx</dt><dd className="mono"><a href={txUrl(rc.txHash)} target="_blank" rel="noreferrer">{short(rc.txHash)}</a></dd>
            <dt>renderHash</dt><dd className="mono"><a href={`/verify?q=${rc.renderHash}`}>{short(rc.renderHash)}</a></dd>
          </dl>
        </div>
      )}
    </div>
  );
}

/** Shows the refusal: an agent without a Self Agent ID never gets a 402. */
export function AnonBot() {
  const [r, setR] = useState<any>();
  const [busy, setBusy] = useState(false);
  return (
    <div className="card">
      <h2>Try as anonymous bot</h2>
      <p className="sub">A scraper with no Self Agent ID asks for a render of licence #4.</p>
      <button className="btn secondary" data-testid="anon" disabled={busy} onClick={async () => {
        setBusy(true);
        setR(await api("/anon/render", { method: "POST", body: JSON.stringify({ licenceId: 4, format: "9:16", prompt: "cafe ad" }) }).catch((e) => ({ error: (e as Error).message })));
        setBusy(false);
      }}>{busy ? "Trying…" : "Try as anonymous bot"}</button>
      {r && (
        <div data-testid="anon-result">
          <Steps steps={r.steps ?? []} only={["self", "quote"]} />
          <p><span className="badge fail">refused {r.status}</span> {r.body?.error}: {r.body?.reason} · <strong>{r.paymentRequiredIssued ? "a 402 was issued" : "no 402 issued, nothing to pay"}</strong></p>
        </div>
      )}
    </div>
  );
}

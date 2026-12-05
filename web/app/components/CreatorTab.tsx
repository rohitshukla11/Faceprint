"use client";
import { useCallback, useEffect, useState } from "react";
import { useSignMessage } from "wagmi";
import { DNL_CATEGORIES, encodeDoNotList, type DnlCategory } from "@faceprint/chain/dnl";
import { consentMessage, mediaHash } from "@faceprint/chain/consent";
import { FORMAT } from "@faceprint/chain/registry";
import { parseUnits } from "viem";
import { api } from "../lib/api";
import { NET, SERVICE_URL, fmtToken, txUrl } from "../lib/config";
import { registerLicence, revokeLicence } from "../lib/tx";

type Licence = {
  id: string; pricePerRender: string; renderCap: number; renderCount: number; formats: string[]; expiry: number; revoked: boolean;
  earnedAtomic: string; renders: number; photos: number; registerTx: string;
};
const DEFAULT_DNL: DnlCategory[] = ["alcohol", "gambling", "minors", "politics"];

export function CreatorTab({ address, token }: { address: `0x${string}`; token?: string }) {
  const [licences, setLicences] = useState<Licence[]>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [open, setOpen] = useState<string>();
  const [last, setLast] = useState<{ text: string; tx?: string }>();

  const load = useCallback(async () => {
    try { setLicences((await api<{ licences: Licence[] }>(`/creator/${address}/licences`)).licences); } catch (e) { setErr((e as Error).message); }
  }, [address]);
  useEffect(() => { void load(); }, [load]);

  // create licence form
  const [price, setPrice] = useState("0.01");
  const [cap, setCap] = useState(10);
  const [formats, setFormats] = useState<string[]>(["9:16", "1:1", "16:9"]);
  const [dnl, setDnl] = useState<DnlCategory[]>(DEFAULT_DNL);
  const [keywords, setKeywords] = useState("");
  const [days, setDays] = useState(30);

  const create = async () => {
    setErr(undefined); setBusy("create");
    try {
      const list = encodeDoNotList({ categories: dnl, keywords: keywords.split(",").map((k) => k.trim()).filter(Boolean) });
      const r = await registerLicence({
        priceAtomic: parseUnits(price, NET.token.decimals), cap, formats: formats.reduce((s, f) => s | FORMAT[f as keyof typeof FORMAT], 0),
        dnlHash: list.hash, dnlUri: list.uri, expiry: BigInt(Math.floor(Date.now() / 1000) + days * 86400),
      });
      setLast({ text: `Licence #${r.licenceId} registered${r.tagged ? " (attribution tag verified)" : ""}`, tx: r.hash });
      await load();
      if (r.licenceId !== undefined) setOpen(r.licenceId.toString());
    } catch (e) { setErr((e as Error).message.split("\n")[0]); }
    setBusy(undefined);
  };

  const revoke = async (id: string) => {
    if (!window.confirm(`Revoke licence #${id}? Renders stop at once and your reference photos are deleted.`)) return;
    setErr(undefined); setBusy(`revoke-${id}`);
    try {
      const r = await revokeLicence(BigInt(id));
      const p = await api<{ purged: boolean; totalDeleted?: number }>(`/media/${id}/revoked`, { method: "POST" }).catch((e) => ({ purged: false, reason: (e as Error).message }) as { purged: boolean; totalDeleted?: number });
      setLast({ text: `Licence #${id} revoked. Reference photos deleted: ${p.totalDeleted ?? 0}.`, tx: r.hash });
      await load();
    } catch (e) { setErr((e as Error).message.split("\n")[0]); }
    setBusy(undefined);
  };

  const earned = (licences ?? []).reduce((s, l) => s + BigInt(l.earnedAtomic), 0n);
  const renders = (licences ?? []).reduce((s, l) => s + l.renders, 0);

  return (
    <div data-testid="creator-tab">
      <div className="card">
        <h2>Earnings</h2>
        <p className="sub">From on-chain render receipts: brands pay per render, straight to your wallet.</p>
        <div className="row" style={{ gap: 24 }}>
          <div><div className="muted">Earned</div><strong data-testid="earned">{fmtToken(earned)}</strong></div>
          <div><div className="muted">Renders</div><strong>{renders}</strong></div>
          <div><div className="muted">Licences</div><strong>{licences?.length ?? "…"}</strong></div>
        </div>
      </div>

      <div className="card">
        <h2>Create a licence</h2>
        <p className="sub">Your terms, on-chain. Demo: synthetic faces only.</p>
        <div className="grid">
          <label>Price per render ({NET.token.symbol})<input data-testid="price" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" /></label>
          <label>Render cap<input data-testid="cap" type="number" min={1} value={cap} onChange={(e) => setCap(Number(e.target.value))} /></label>
          <label>Expires in (days)<input data-testid="days" type="number" min={1} value={days} onChange={(e) => setDays(Number(e.target.value))} /></label>
        </div>
        <h3>Formats</h3>
        <div className="checks">
          {Object.keys(FORMAT).map((f) => (
            <label key={f}><input type="checkbox" checked={formats.includes(f)} onChange={(e) => setFormats(e.target.checked ? [...formats, f] : formats.filter((x) => x !== f))} />{f}</label>
          ))}
        </div>
        <h3>Never use my face for</h3>
        <div className="checks">
          {(Object.keys(DNL_CATEGORIES) as DnlCategory[]).map((c) => (
            <label key={c}><input type="checkbox" checked={dnl.includes(c)} onChange={(e) => setDnl(e.target.checked ? [...dnl, c] : dnl.filter((x) => x !== c))} />{c}</label>
          ))}
        </div>
        <label style={{ marginTop: 8 }}>Other words (comma separated)<input value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="e.g. crypto, energy drink" /></label>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn" data-testid="create-licence" disabled={!!busy || !formats.length} onClick={create}>{busy === "create" ? "Confirm in your wallet…" : "Create licence"}</button>
        </div>
      </div>

      {last && <div className="notice" data-testid="last-result">{last.text} {last.tx && <a href={txUrl(last.tx)} target="_blank" rel="noreferrer">view tx</a>}</div>}
      {err && <p className="err" data-testid="creator-error">{err}</p>}

      <div className="card">
        <h2>My licences</h2>
        {!licences ? <p className="muted">Loading…</p> : !licences.length ? <p className="muted">No licences yet.</p> : (
          <table data-testid="licences">
            <thead><tr><th>#</th><th>Price</th><th>Renders</th><th>Earned</th><th>Formats</th><th>Photos</th><th>Status</th><th /></tr></thead>
            <tbody>
              {licences.map((l) => {
                const expired = l.expiry * 1000 < Date.now();
                return (
                  <tr key={l.id} data-licence={l.id}>
                    <td><a href={txUrl(l.registerTx)} target="_blank" rel="noreferrer">#{l.id}</a></td>
                    <td>{fmtToken(l.pricePerRender)}</td>
                    <td>{l.renderCount}/{l.renderCap}</td>
                    <td>{fmtToken(l.earnedAtomic)}</td>
                    <td>{l.formats.join(" ")}</td>
                    <td data-testid={`photos-${l.id}`}>{l.photos}</td>
                    <td>{l.revoked ? <span className="badge fail">revoked</span> : expired ? <span className="badge warn">expired</span> : <span className="badge ok">active</span>}</td>
                    <td><div className="row" style={{ flexWrap: "nowrap" }}>
                      {!l.revoked && !expired && <button className="btn secondary" onClick={() => setOpen(open === l.id ? undefined : l.id)}>Photos</button>}
                      {!l.revoked && <button className="btn danger" data-testid={`revoke-${l.id}`} disabled={!!busy} onClick={() => revoke(l.id)}>{busy === `revoke-${l.id}` ? "Revoking…" : "Revoke"}</button>}
                    </div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {open && <Photos key={open} licenceId={open} token={token} onDone={load} />}
    </div>
  );
}

/** Reference photos behind an explicit consent: the licence terms in plain English, signed with the images. */
function Photos({ licenceId, token, onDone }: { licenceId: string; token?: string; onDone: () => void }) {
  const { signMessageAsync } = useSignMessage();
  const [terms, setTerms] = useState<string>();
  const [agree, setAgree] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [msg, setMsg] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<{ id: string; link: string }[]>([]);

  const loadItems = useCallback(async () => {
    if (!token) return;
    try { setItems((await api<{ items: { id: string; link: string }[] }>(`/media/${licenceId}`, { token })).items); } catch { setItems([]); }
  }, [licenceId, token]);
  useEffect(() => {
    api<{ terms: string }>(`/licences/${licenceId}/terms`).then((r) => setTerms(r.terms)).catch((e) => setMsg((e as Error).message));
    void loadItems();
  }, [licenceId, loadItems]);

  const upload = async () => {
    setBusy(true); setMsg(undefined);
    try {
      const images = await Promise.all(files.map(async (f) => ({ mime: f.type, bytes: new Uint8Array(await f.arrayBuffer()) })));
      const timestamp = Math.floor(Date.now() / 1000);
      const message = consentMessage({ licenceId: BigInt(licenceId), terms: terms!, imageHashes: images.map((i) => mediaHash(i.bytes)), timestamp, chainId: NET.chainId });
      const signature = await signMessageAsync({ message });
      const b64 = (u: Uint8Array) => { let s = ""; for (const x of u) s += String.fromCharCode(x); return btoa(s); };
      const r = await api<{ items: unknown[] }>(`/media/${licenceId}`, { method: "POST", body: JSON.stringify({ images: images.map((i) => ({ mime: i.mime, base64: b64(i.bytes) })), timestamp, signature }) });
      setMsg(`Uploaded ${r.items.length} photo(s), encrypted at rest. Revoking the licence deletes them.`);
      setFiles([]); setAgree(false);
      await loadItems(); onDone();
    } catch (e) { setMsg((e as Error).message.split("\n")[0]); }
    setBusy(false);
  };

  return (
    <div className="card" data-testid="photos-panel">
      <h2>Reference photos for licence #{licenceId}</h2>
      <p className="sub">Up to 5 PNG, JPEG or WebP, 5 MB each. Stored encrypted, never public; private previews expire after 5 minutes.</p>
      <pre className="terms" data-testid="terms">{terms ?? "Loading the licence terms…"}</pre>
      <label className="consent">
        <input type="checkbox" data-testid="consent" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
        I consent: these are photos of me (synthetic for this demo) and brands may render ads with them on exactly these terms.
      </label>
      <div className="row" style={{ marginTop: 8 }}>
        <input type="file" data-testid="files" accept="image/png,image/jpeg,image/webp" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 5))} />
        <button className="btn" data-testid="upload" disabled={!agree || !files.length || !terms || busy} onClick={upload}>{busy ? "Sign in your wallet…" : "Sign consent and upload"}</button>
      </div>
      {msg && <p className="muted" data-testid="upload-result">{msg}</p>}
      {items.length > 0 && (
        <div className="thumbs" data-testid="thumbs">
          {items.map((i) => <img key={i.id} src={`${SERVICE_URL}${i.link}`} alt="reference (synthetic)" />)}
        </div>
      )}
      {!token && <p className="muted">Sign in to see your private previews.</p>}
    </div>
  );
}

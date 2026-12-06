"use client";
import { useCallback, useEffect, useState } from "react";
import { useSignMessage } from "wagmi";
import { DEFAULT_VIDEO_MULTIPLIER, DNL_CATEGORIES, encodeDoNotList, videoPrice, type DnlCategory } from "@faceprint/chain/dnl";
import { consentMessage, mediaHash } from "@faceprint/chain/consent";
import { FORMAT } from "@faceprint/chain/registry";
import { parseUnits } from "viem";
import { api } from "../lib/api";
import { NET, REGISTRY, SERVICE_URL, addrUrl, fmtToken, short, txUrl } from "../lib/config";
import { registerLicence, revokeLicence } from "../lib/tx";
import { SYNTHETIC_NOTE, profileOf } from "../lib/creators";

type Licence = {
  id: string; pricePerRender: string; renderCap: number; renderCount: number; formats: string[]; expiry: number; revoked: boolean;
  earnedAtomic: string; renders: number; photos: number; registerTx: string; video?: { allowed: boolean; multiplier: number };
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

  const [price, setPrice] = useState("0.01");
  const [cap, setCap] = useState(10);
  const [formats, setFormats] = useState<string[]>(["9:16", "1:1", "16:9"]);
  const [dnl, setDnl] = useState<DnlCategory[]>(DEFAULT_DNL);
  const [keywords, setKeywords] = useState("");
  const [days, setDays] = useState(30);
  const [videoOk, setVideoOk] = useState(true);
  const [multiplier, setMultiplier] = useState(String(DEFAULT_VIDEO_MULTIPLIER));
  const videoOn = videoOk && formats.includes("9:16");

  const create = async () => {
    setErr(undefined); setBusy("create");
    try {
      const list = encodeDoNotList({
        categories: dnl, keywords: keywords.split(",").map((k) => k.trim()).filter(Boolean),
        video: { allowed: videoOn, multiplier: Number(multiplier) },
      });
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

  const me = profileOf(address);
  const all = licences ?? [];
  const now = Date.now();
  const active = all.filter((l) => !l.revoked && l.expiry * 1000 > now);
  const earned = all.reduce((s, l) => s + BigInt(l.earnedAtomic), 0n);
  const renders = all.reduce((s, l) => s + l.renders, 0);
  const photos = all.filter((l) => !l.revoked).reduce((s, l) => s + l.photos, 0);

  return (
    <div className="stack" data-testid="creator-tab">
      <section className="surface profile" aria-label="Your creator profile">
        <div className="bigav" aria-hidden={!me}>{me ? <img src={me.face} alt={me.synthetic ? `${me.name}: AI-generated face, not a real person` : me.name} /> : address.slice(2, 3).toUpperCase()}</div>
        <div className="body">
          <div>
            <span className="eyebrow">Creator profile</span>
            <h1>{me?.name ?? short(address)}</h1>
            <p className="sub">Brands&apos; agents render ads with your face only on your licence terms, and pay per render straight to your wallet.</p>
          </div>
          <div className="chips">
            {active.length ? <span className="chip lime">● Listed</span> : <span className="chip">No active licence</span>}
            {me && <span className="chip">{me.niche}</span>}
            {me ? (me.synthetic ? <span className="chip violet" title={SYNTHETIC_NOTE}>Synthetic · AI-generated</span> : <span className="chip lime">Real creator · own photo, with consent</span>) : <span className="chip amber">Synthetic faces only (demo)</span>}
            <a className="chip sky" href={addrUrl(REGISTRY)} target="_blank" rel="noreferrer">Terms on Celo ↗</a>
            <a className="chip violet" href={addrUrl(address)} target="_blank" rel="noreferrer">Paid to {short(address)} ↗</a>
          </div>
          <p className="tiny muted">{NET.chainId === 42220 ? "Celo mainnet" : "Testnet demo"}: your licences and every render receipt are public on {NET.chainId === 42220 ? "Celo" : "Celo Sepolia"}. Your reference photos are not: they are stored encrypted.</p>
        </div>
      </section>

      <section className="stats" aria-label="Your numbers">
        <div className="stat accent"><span className="k">Earned ({NET.token.symbol})</span><span className="v" data-testid="earned">{fmtToken(earned)}</span><span className="n"><a href={addrUrl(address)} target="_blank" rel="noreferrer">On the explorer ↗</a></span></div>
        <div className="stat"><span className="k">Renders</span><span className="v">{licences ? renders : "—"}</span><span className="n">paid and settled</span></div>
        <div className="stat"><span className="k">Active licences</span><span className="v">{licences ? active.length : "—"}</span></div>
        <div className="stat"><span className="k">Revoked</span><span className="v">{licences ? all.filter((l) => l.revoked).length : "—"}</span></div>
        <div className="stat"><span className="k">Photos</span><span className="v">{licences ? photos : "—"}</span><span className="n">encrypted, never public</span></div>
      </section>

      {last && <div className="okbar" data-testid="last-result">{last.text} {last.tx && <a href={txUrl(last.tx)} target="_blank" rel="noreferrer">Transaction ↗</a>}</div>}
      {err && <div className="errbox" data-testid="creator-error">{err}</div>}

      <section className="limepanel" aria-label="Create a licence">
        <div>
          <h2>Set your terms</h2>
          <p className="lead">A new licence on your face: one transaction from your wallet. Anything outside these terms is refused before a render starts.</p>
        </div>
        <div className="inner">
          <div className="fgrid">
            <label className="f">Price per render ({NET.token.symbol})<input data-testid="price" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" /></label>
            <label className="f">Render cap<input data-testid="cap" type="number" min={1} value={cap} onChange={(e) => setCap(Number(e.target.value))} /></label>
            <label className="f">Licence length (days)<input data-testid="days" type="number" min={1} value={days} onChange={(e) => setDays(Number(e.target.value))} /></label>
          </div>
          <div className="fgroup">
            <span>Formats</span>
            <div className="checks">
              {Object.keys(FORMAT).map((f) => (
                <label key={f}><input type="checkbox" checked={formats.includes(f)} onChange={(e) => setFormats(e.target.checked ? [...formats, f] : formats.filter((x) => x !== f))} />{f}</label>
              ))}
            </div>
          </div>
          <div className="fgroup">
            <span>Video</span>
            <div className="checks">
              <label><input type="checkbox" data-testid="video-allowed" checked={videoOk} disabled={!formats.includes("9:16")} onChange={(e) => setVideoOk(e.target.checked)} />Allow 4-second 9:16 video ads</label>
              <label>Video price ×<input data-testid="video-multiplier" style={{ width: 64, marginLeft: 6 }} inputMode="decimal" value={multiplier} disabled={!videoOn} onChange={(e) => setMultiplier(e.target.value)} /></label>
              <span className="small muted">{videoOn && /^\d+(\.\d{1,2})?$/.test(multiplier) && Number(multiplier) >= 1 && Number(multiplier) <= 10 && /^\d+(\.\d+)?$/.test(price)
                ? `= ${fmtToken(videoPrice(parseUnits(price, NET.token.decimals), Number(multiplier)).toString())} per video`
                : videoOn ? "multiplier 1 to 10" : "no video"}</span>
            </div>
          </div>
          <div className="fgroup">
            <span>Never use my face for</span>
            <div className="checks">
              {(Object.keys(DNL_CATEGORIES) as DnlCategory[]).map((c) => (
                <label key={c}><input type="checkbox" checked={dnl.includes(c)} onChange={(e) => setDnl(e.target.checked ? [...dnl, c] : dnl.filter((x) => x !== c))} />{c === "claims" ? "medical or performance claims" : c}</label>
              ))}
            </div>
          </div>
          <label className="f">Other words (comma separated)<input value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="e.g. crypto, energy drink" /></label>
          <span className="row">
            <button type="button" className="btn k-ink lg" data-testid="create-licence" disabled={!!busy || !formats.length} onClick={create}>{busy === "create" ? "Confirm in your wallet…" : "Create licence"}</button>
            <span className="small muted">One transaction on Celo, tagged for attribution.</span>
          </span>
        </div>
      </section>

      {open && <Photos key={open} licenceId={open} token={token} onDone={load} />}

      <div className="grid2">
        <section className="surface lg" aria-label="Your licences">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2>Your licences ({all.length})</h2>
            {licences && <span className="small muted">{active.length} active · {all.filter((l) => l.revoked).length} revoked</span>}
          </div>
          {!licences ? <p className="muted">Loading…</p> : !all.length ? <p className="muted">No licences yet. Set your terms above.</p> : (
            <ul className="list" data-testid="licences">
              {all.map((l) => {
                const expired = l.expiry * 1000 < now;
                return (
                  <li className="li" key={l.id} data-licence={l.id}>
                    <span className="main">
                      <span className="t">
                        <a href={txUrl(l.registerTx)} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>Licence #{l.id}</a>
                        {l.revoked ? <span className="status bad">revoked</span> : expired ? <span className="status">expired</span> : <span className="status ok">active</span>}
                      </span>
                      <span className="d">
                        {fmtToken(l.pricePerRender)} per render · {l.renderCount}/{l.renderCap} used · {l.formats.join(" ")}{l.video?.allowed ? ` · video ×${l.video.multiplier}` : " · no video"} · earned {fmtToken(l.earnedAtomic)} · photos <span data-testid={`photos-${l.id}`}>{l.photos}</span> · until {new Date(l.expiry * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                      </span>
                    </span>
                    <span className="row">
                      {!l.revoked && !expired && <button type="button" className="k-quiet" onClick={() => setOpen(open === l.id ? undefined : l.id)}>Photos</button>}
                      {!l.revoked && <button type="button" className="btn k-danger sm" data-testid={`revoke-${l.id}`} disabled={!!busy} onClick={() => revoke(l.id)}>{busy === `revoke-${l.id}` ? "Revoking…" : "Revoke"}</button>}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <section className="inkpanel" style={{ padding: 24 }} aria-label="Your public record">
          <span className="eyebrow">Your public record</span>
          <h2>Anyone can check whether an ad of your face was licensed and paid, straight from the registry on Celo, without trusting Faceprint.</h2>
          <span className="row">
            <a className="btn k-lime sm" href="/verify">Verify a render</a>
            <a className="pill k-ghost-dark sm" href={addrUrl(REGISTRY)} target="_blank" rel="noreferrer">The registry ↗</a>
          </span>
        </section>
      </div>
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
    <section className="surface lg" data-testid="photos-panel" aria-label="Reference photos">
      <div>
        <span className="eyebrow">Consent</span>
        <h2>Reference photos for licence #{licenceId}</h2>
        <p className="sub">Up to 5 PNG, JPEG or WebP, 5 MB each. Stored encrypted, never public; private previews expire after 5 minutes.</p>
      </div>
      <pre className="terms" data-testid="terms">{terms ?? "Loading the licence terms…"}</pre>
      <label className="consent">
        <input type="checkbox" data-testid="consent" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
        <span>I consent: these are photos of me (synthetic for this demo) and brands may render ads with them on exactly these terms.</span>
      </label>
      <span className="row">
        <input type="file" data-testid="files" accept="image/png,image/jpeg,image/webp" multiple style={{ maxWidth: 360 }} onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 5))} />
        <button type="button" className="btn k-ink" data-testid="upload" disabled={!agree || !files.length || !terms || busy} onClick={upload}>{busy ? "Sign in your wallet…" : "Sign consent and upload"}</button>
      </span>
      {msg && <p className="small muted" data-testid="upload-result">{msg}</p>}
      {items.length > 0 && (
        <div className="thumbs" data-testid="thumbs">
          {items.map((i) => <img key={i.id} src={`${SERVICE_URL}${i.link}`} alt="reference (synthetic)" />)}
        </div>
      )}
      {!token && <p className="small muted">Sign in to see your private previews.</p>}
    </section>
  );
}

"use client";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { REGISTRY, addrUrl, fmtToken, short, txUrl } from "../lib/config";
import { AppShell } from "./Shell";

/** Anyone can check a render: by its settle tx hash or the image's renderHash (keccak256 of the bytes). */
export function Verify() {
  const [q, setQ] = useState("");
  const [r, setR] = useState<any>();
  const [busy, setBusy] = useState(false);
  const look = async (v = q) => {
    setBusy(true);
    setR(await api(`/verify/${v.trim()}`).catch((e) => ({ found: false, error: (e as Error).message })));
    setBusy(false);
  };
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("q");
    if (v) { setQ(v); void look(v); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const rc = r?.receipt;
  return (
    <AppShell narrow>
      <div className="pagehead">
        <h1>Verify a render</h1>
        <p>Paste a settle transaction hash or a renderHash. Receipts live on-chain in the <a href={addrUrl(REGISTRY)} target="_blank" rel="noreferrer">FaceprintRegistry ↗</a>: no need to trust Faceprint.</p>
      </div>
      <section className="limepanel" aria-label="Look up a receipt">
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (q) void look(); }}>
          <input data-testid="verify-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="0x… settle tx or renderHash" style={{ flex: 1, minWidth: 240 }} />
          <button type="submit" className="btn k-ink" data-testid="verify-go" disabled={busy || !q}>{busy ? "Looking…" : "Verify"}</button>
        </form>
      </section>
      {r && (!r.found ? (
        <div className="errbox" data-testid="verify-result">No receipt found{r.error ? `: ${r.error}` : ""}.</div>
      ) : (
        <section className="inkpanel" style={{ padding: 24 }} data-testid="verify-result">
          <span className="eyebrow">Receipt #{rc.receiptId}</span>
          <h2>Licensed and paid</h2>
          <div className="chips">
            <span className="status lime">on-chain receipt</span>
            {r.tagged ? <span className="status ok">attribution tag verified</span> : null}
            {r.service?.media && r.service.media !== "image" && <span className="status amber" data-testid="verify-media">{r.service.contentLabel ?? r.service.media}</span>}
            <span className="status" data-testid="verify-label">{r.service?.label ?? (rc.selfPaid ? "self-paid" : "paid by brand")}</span>
          </div>
          <dl className="kv">
            <dt>Licence</dt><dd>#{rc.licenceId} by <span className="mono">{rc.creator}</span></dd>
            <dt>Paid</dt><dd>{fmtToken(rc.amount)} by <span className="mono">{rc.payer}</span> ({rc.scheme === "exact" ? "x402 exact" : "escrow"})</dd>
            <dt>Format</dt><dd>{r.service?.media === "video" ? `video, ${rc.format}, 4 s` : r.service?.media === "motion-preview" ? `motion preview (not AI video), ${rc.format}` : rc.format}</dd>
            <dt>renderHash</dt><dd className="mono" data-testid="verify-renderhash">{rc.renderHash}</dd>
            {r.service?.firstFrameHash && <><dt>First frame</dt><dd className="mono">{r.service.firstFrameHash} <span className="small muted">(the licensed image the clip starts from; renderHash is keccak256 of the MP4)</span></dd></>}
            <dt>promptHash</dt><dd className="mono">{rc.promptHash}</dd>
            {r.service?.renderer && <><dt>Renderer</dt><dd>{r.service.renderer}{r.service.renderCostUsd ? ` · $${r.service.renderCostUsd}` : ""}</dd></>}
            {r.service?.videoModel && <><dt>Video model</dt><dd>{r.service.videoModel}{r.service.videoCostUsd ? ` · $${r.service.videoCostUsd}` : ""}</dd></>}
            <dt>Settle tx</dt><dd className="mono"><a href={txUrl(rc.txHash)} target="_blank" rel="noreferrer">{short(rc.txHash)} ↗</a></dd>
            {r.service?.paymentTx && <><dt>Payment tx</dt><dd className="mono"><a href={txUrl(r.service.paymentTx)} target="_blank" rel="noreferrer">{short(r.service.paymentTx)} ↗</a></dd></>}
          </dl>
        </section>
      ))}
    </AppShell>
  );
}

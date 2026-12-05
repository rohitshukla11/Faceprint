"use client";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { REGISTRY, addrUrl, fmtToken, short, txUrl } from "../lib/config";
import { AppHeader, Footer } from "./Dashboard";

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
    <>
      <AppHeader />
      <main className="page">
        <div className="in">
          <div className="panel-lime">
            <div className="eyebrow">Public record</div>
            <h1 className="title">Verify a render</h1>
            <p className="sub">Paste a settle transaction hash or a renderHash. Receipts live on-chain in the <a href={addrUrl(REGISTRY)} target="_blank" rel="noreferrer">FaceprintRegistry ↗</a>: no need to trust Faceprint.</p>
            <div className="inner">
              <div className="row">
                <input data-testid="verify-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="0x…" style={{ flex: 1, minWidth: 260 }} />
                <button className="btn" data-testid="verify-go" disabled={busy || !q} onClick={() => look()}>{busy ? "Looking…" : "Verify"}</button>
              </div>
            </div>
          </div>
          {r && (
            <div className={`card ${r.found ? "dark" : ""}`} data-testid="verify-result">
              {!r.found ? <p className="err" style={{ margin: 0 }}>No receipt found{r.error ? `: ${r.error}` : ""}.</p> : (
                <>
                  <div className="eyebrow">Receipt</div>
                  <h2>Licensed and paid</h2>
                  <div className="chips" style={{ marginBottom: 16 }}>
                    <span className="chip lime">#{rc.receiptId}</span>
                    {r.tagged ? <span className="chip ok">attribution tag verified</span> : null}
                    <span className="chip" data-testid="verify-label">{r.service?.label ?? (rc.selfPaid ? "self-paid" : "paid by brand")}</span>
                  </div>
                  <dl className="kv">
                    <dt>Licence</dt><dd>#{rc.licenceId} by <span className="mono">{rc.creator}</span></dd>
                    <dt>Paid</dt><dd>{fmtToken(rc.amount)} by <span className="mono">{rc.payer}</span> ({rc.scheme === "exact" ? "x402 exact" : "escrow"})</dd>
                    <dt>Format</dt><dd>{rc.format}</dd>
                    <dt>renderHash</dt><dd className="mono" data-testid="verify-renderhash">{rc.renderHash}</dd>
                    <dt>promptHash</dt><dd className="mono">{rc.promptHash}</dd>
                    {r.service?.renderer && <><dt>Renderer</dt><dd>{r.service.renderer}{r.service.renderCostUsd ? ` · $${r.service.renderCostUsd}` : ""}</dd></>}
                    <dt>Settle tx</dt><dd className="mono"><a href={txUrl(rc.txHash)} target="_blank" rel="noreferrer">{short(rc.txHash)} ↗</a></dd>
                    {r.service?.paymentTx && <><dt>Payment tx</dt><dd className="mono"><a href={txUrl(r.service.paymentTx)} target="_blank" rel="noreferrer">{short(r.service.paymentTx)} ↗</a></dd></>}
                  </dl>
                </>
              )}
            </div>
          )}
        </div>
      </main>
      <Footer />
    </>
  );
}

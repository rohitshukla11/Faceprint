"use client";
/**
 * Every demo creator with their live licence on the registry: price, renders, expiry and formats, as cards. The
 * author's own photo (with his consent) and the synthetic creators' AI-generated faces (labelled as such) are shown.
 */
import { VIDEO_ENABLED, addrUrl, fmtToken, short, txUrl } from "../lib/config";
import { SYNTHETIC_NOTE, useCreators, type CreatorEntry } from "../lib/creators";
import { videoPrice } from "@faceprint/chain/dnl";
import { AppShell } from "./Shell";

const day = (s: number) => new Date(s * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

export function Creators() {
  const { entries, error } = useCreators();
  return (
    <AppShell>
      <div className="pagehead">
        <h1>Creators</h1>
        <p>Everyone licensing their face on the Faceprint registry. Brands&apos; agents pay per render, only on each creator&apos;s terms.</p>
      </div>
      {error ? <div className="errbox">{error}</div> : !entries ? <div className="surface" style={{ height: 160 }} /> : (
        <ul className="ccards" data-testid="creators">
          {entries.map((e) => <CreatorCard key={`${e.profile.address}-${e.profile.name}`} e={e} />)}
        </ul>
      )}
    </AppShell>
  );
}

export function CreatorCard({ e }: { e: CreatorEntry }) {
  const { profile: p, active: l } = e;
  return (
    <li className="ccard" data-creator={p.name}>
      <div className="ph">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={p.card} alt={p.synthetic ? `${p.name}: AI-generated face, not a real person` : p.name} />
        <span className="chip niche">{p.niche}</span>
      </div>
      <div className="bd">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <b className="nm">{p.name}</b>
          {l ? <span className="status ok">Open to requests</span> : <span className="status">No active licence</span>}
        </div>
        <span className="chips">
          {p.synthetic ? <span className="chip violet" title={SYNTHETIC_NOTE}>Synthetic · AI-generated</span> : <span className="chip lime">Real creator · own photo, with consent</span>}
          {l && l.photos > 0 && <span className="chip sky">Photo consent signed by the creator&apos;s wallet</span>}
        </span>
        <span className="small">{p.bio}</span>
        {l ? (
          <>
            <dl className="cfacts">
              <div><dt>Per render</dt><dd>{fmtToken(l.pricePerRender)}</dd></div>
              <div><dt>Video</dt><dd data-testid={`video-price-${l.id}`}>{!VIDEO_ENABLED ? "not offered on this site" : l.video?.allowed ? `${fmtToken(videoPrice(BigInt(l.pricePerRender), l.video.multiplier).toString())} (×${l.video.multiplier})` : "not allowed"}</dd></div>
              <div><dt>Renders</dt><dd>{l.renderCount}/{l.renderCap}</dd></div>
              <div><dt>Until</dt><dd>{day(l.expiry)}</dd></div>
            </dl>
            <span className="small muted">Licence <a href={txUrl(l.registerTx)} target="_blank" rel="noreferrer">#{l.id} ↗</a> · formats {l.formats.join(", ")}</span>
            <span className="row" style={{ marginTop: "auto" }}>
              <a className="btn k-ink sm" href={`/dashboard?role=brand&licence=${l.id}#brief`} data-testid={`brief-${l.id}`}>Brief an agent</a>
              <a className="k-quiet" href={addrUrl(p.address)} target="_blank" rel="noreferrer">{short(p.address)} ↗</a>
            </span>
          </>
        ) : <span className="small muted">Not taking renders right now.</span>}
        {p.synthetic && <span className="tiny muted">{SYNTHETIC_NOTE}.</span>}
      </div>
    </li>
  );
}

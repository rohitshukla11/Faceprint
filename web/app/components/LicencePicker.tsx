"use client";
/**
 * The brand picks a creator's standing licence: one card per licence with the creator, the price per image, the
 * video price (or "images only"), formats, renders left, expiry and the do-not list in plain words. Active licences
 * have "Use this licence"; revoked, expired or used-up ones are shown greyed with the reason and can't be chosen.
 */
import { videoPrice } from "@faceprint/chain/dnl";
import { VIDEO_ENABLED, fmtToken } from "../lib/config";
import { licenceState, plainDoNotList, type CreatorEntry, type Licence, type Profile } from "../lib/creators";

export type Picked = { profile: Profile; licence: Licence };

const day = (s: number) => new Date(s * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const possessive = (name: string) => (name.endsWith("s") ? `${name}'` : `${name}'s`);
const videoText = (l: Licence) => (VIDEO_ENABLED && l.video?.allowed ? fmtToken(videoPrice(BigInt(l.pricePerRender), l.video.multiplier).toString()) : undefined);

/** "Licensing Asha's face under licence #9: 0.02 USDC per image, video 0.06 USDC, no alcohol / medical claims / politics, expires 20 Dec 2026." */
export function licenceSummary({ profile: p, licence: l }: Picked) {
  const dnl = plainDoNotList(l);
  const v = videoText(l);
  return `Licensing ${possessive(p.name)} face under licence #${l.id}: ${fmtToken(l.pricePerRender)} per image, ${v ? `video ${v}` : "images only"}` +
    `${dnl.length ? `, no ${dnl.join(" / ")}` : ""}, expires ${day(l.expiry)}.`;
}

/** Active licences first, then each creator's two most recent inactive ones (greyed). */
function cardsOf(entries: CreatorEntry[]): Picked[] {
  const out: Picked[] = [];
  for (const e of entries) {
    const ls = [...e.licences].sort((a, b) => Number(b.id) - Number(a.id));
    out.push(...ls.filter((l) => licenceState(l) === "active").map((licence) => ({ profile: e.profile, licence })));
  }
  for (const e of entries) {
    const ls = [...e.licences].sort((a, b) => Number(b.id) - Number(a.id));
    out.push(...ls.filter((l) => licenceState(l) !== "active").slice(0, 2).map((licence) => ({ profile: e.profile, licence })));
  }
  return out;
}

const REASON = { revoked: "Revoked by the creator", expired: "Expired", used: "Render cap used up", unreadable: "Terms unreadable: renders refused" } as const;

export function LicencePicker({ entries, picked, onPick }: { entries?: CreatorEntry[]; picked?: string; onPick: (p: Picked) => void }) {
  if (!entries) return <span className="small">Loading creators…</span>;
  return (
    <ul className="lcards" data-testid="licence-picker">
      {cardsOf(entries).map(({ profile: p, licence: l }) => {
        const state = licenceState(l);
        const dnl = plainDoNotList(l);
        const v = videoText(l);
        return (
          <li key={l.id} data-licence-card={l.id} data-state={state} className={`lcard${state !== "active" ? " off" : ""}${picked === l.id ? " on" : ""}`}>
            <div className="who">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.face} alt={p.synthetic ? `${p.name}: AI-generated face, not a real person` : p.name} />
              <span>
                <b>{p.name}</b>
                <span className="tiny">{p.synthetic ? "Synthetic · AI-generated" : "Real creator · own photo, signed consent"} · licence #{l.id}</span>
              </span>
            </div>
            <dl className="lfacts">
              <div><dt>Image</dt><dd>{fmtToken(l.pricePerRender)}</dd></div>
              <div><dt>Video</dt><dd>{v ? `${v} (×${l.video!.multiplier})` : VIDEO_ENABLED ? "images only" : "not offered on this site"}</dd></div>
              <div><dt>Formats</dt><dd>{l.formats.join(" · ")}</dd></div>
              <div><dt>Renders left</dt><dd>{Math.max(0, l.renderCap - l.renderCount)} of {l.renderCap}</dd></div>
              <div><dt>Expires</dt><dd>{day(l.expiry)}</dd></div>
            </dl>
            <span className="tiny">{!l.doNotList ? "Do-not list can't be verified" : dnl.length ? `Never for: ${dnl.join(", ")}` : "No do-not list"}</span>
            {state === "active"
              ? <button type="button" className={`btn sm ${picked === l.id ? "k-ink" : "k-outline"}`} data-testid={`use-licence-${l.id}`} onClick={() => onPick({ profile: p, licence: l })}>{picked === l.id ? "Using this licence ✓" : "Use this licence"}</button>
              : <span className="status bad" data-testid={`licence-off-${l.id}`}>{REASON[state]}</span>}
          </li>
        );
      })}
    </ul>
  );
}

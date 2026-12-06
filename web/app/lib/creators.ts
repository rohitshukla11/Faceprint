"use client";
/**
 * The demo's creators: the project's author (his own photo, published with his consent) and the synthetic demo
 * creators (AI-generated faces of people who don't exist, labelled as such everywhere). Each is an ordinary Sepolia
 * account with a licence on the registry (packages/chain/scripts/seed-creators.ts). Anyone else shows an initial.
 */
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { api } from "./api";

export type Profile = { address: Address; name: string; niche: string; bio: string; face: string; card: string; synthetic: boolean; key?: string };

/**
 * Licences registered for a synthetic persona from another account (the author's, on mainnet): licence id → persona
 * key, from deployments/<net>.json licences[].persona at build time. They are listed under the persona, first.
 */
export const PERSONA_LICENCES: Record<string, string> = (() => {
  try { return JSON.parse(process.env.NEXT_PUBLIC_PERSONA_LICENCES || "{}"); } catch { return {}; }
})();

export const SYNTHETIC_NOTE = "Synthetic demo creator: AI-generated face, not a real person";

export const OWNER: Profile = {
  address: "0x68343Aa0598b7FCAA102769D172e59cdDfae10f2",
  name: "Rohit Shukla",
  niche: "Lifestyle & food",
  bio: "The project's author, licensing his own face for this demo.",
  face: "/creators/rohit.jpg",
  card: "/creators/rohit-card.jpg",
  synthetic: false,
};

export const SYNTHETIC: Profile[] = [
  {
    address: "0x84278A4a70e93E2a3A37E91239eC7e425664779B",
    key: "asha",
    name: "Asha",
    niche: "Lifestyle & food",
    bio: "Lifestyle and food creator: cafés, home cooking and weekend trips.",
    face: "/synthetic/asha.jpg",
    card: "/synthetic/asha.jpg",
    synthetic: true,
  },
  {
    address: "0x8f91811e661e1338548c33f15211Ad973DD85DFB",
    key: "maya",
    name: "Maya Lindqvist",
    niche: "Fitness",
    bio: "Fitness coach: training, activewear and healthy routines.",
    face: "/synthetic/maya.jpg",
    card: "/synthetic/maya.jpg",
    synthetic: true,
  },
];

export const CREATORS: Profile[] = [OWNER, ...SYNTHETIC];
const byAddress = new Map(CREATORS.map((p) => [p.address.toLowerCase(), p]));

export const profileOf = (a?: string | null) => (a ? byAddress.get(a.toLowerCase()) : undefined);
/** "Rohit Shukla", "Asha (synthetic demo creator)", or undefined for anyone else. */
export const displayName = (a?: string | null) => { const p = profileOf(a); return p && (p.synthetic ? `${p.name} (synthetic demo creator)` : p.name); };

export type Licence = {
  id: string; pricePerRender: string; renderCap: number; renderCount: number; formats: string[]; expiry: number; revoked: boolean;
  earnedAtomic: string; renders: number; photos: number; registerTx: string;
  /** from the licence data document (hash-checked by the service); absent = no video */
  video?: { allowed: boolean; multiplier: number };
  /** what the face must never be used for (from the same document) */
  doNotList?: { categories: string[]; keywords: string[] };
};

export type LicenceState = "active" | "revoked" | "expired" | "used" | "unreadable";
/** "unreadable": the terms document doesn't match its on-chain hash, so the service refuses every render (fail closed). */
export const licenceState = (l: Licence): LicenceState =>
  l.revoked ? "revoked" : l.expiry * 1000 <= Date.now() ? "expired" : l.renderCount >= l.renderCap ? "used" : !l.doNotList ? "unreadable" : "active";

const PLAIN: Record<string, string> = {
  politics: "politics", alcohol: "alcohol", gambling: "gambling", minors: "children", tobacco: "tobacco",
  weapons: "weapons", adult: "adult content", claims: "medical claims",
};
/** The do-not list in plain words: ["alcohol", "medical claims", "politics", "“energy drink”"]. */
export const plainDoNotList = (l: Licence) =>
  [...(l.doNotList?.categories ?? []).map((c) => PLAIN[c] ?? c), ...(l.doNotList?.keywords ?? []).map((k) => `“${k}”`)];
export type CreatorEntry = { profile: Profile; licences: Licence[]; active?: Licence };

export const isActive = (l: Licence) => !l.revoked && l.expiry * 1000 > Date.now() && l.renderCount < l.renderCap;

/**
 * Every demo creator with their licences from the chain (via the service); `active` is the one brands can use.
 * Persona licences come first (the featured creator); a synthetic account with no licences here is left out.
 */
export function useCreators() {
  const [entries, setEntries] = useState<CreatorEntry[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    Promise.all(CREATORS.map(async (profile) => ({ profile, licences: (await api<{ licences: Licence[] }>(`/creator/${profile.address}/licences`)).licences })))
      .then((fetched) => {
        const entry = (profile: Profile, licences: Licence[]): CreatorEntry =>
          ({ profile, licences, active: licences.filter(isActive).sort((a, b) => Number(b.id) - Number(a.id))[0] });
        const out: CreatorEntry[] = [];
        for (const key of new Set(Object.values(PERSONA_LICENCES))) {
          const base = SYNTHETIC.find((p) => p.key === key);
          const from = fetched.find((f) => f.licences.some((l) => PERSONA_LICENCES[l.id] === key));
          if (!base || !from) continue;
          const licences = from.licences.filter((l) => PERSONA_LICENCES[l.id] === key);
          out.push(entry({ ...base, address: from.profile.address, bio: `${base.bio} Licence registered from the project author's account.` }, licences));
        }
        for (const f of fetched) {
          const licences = f.licences.filter((l) => !PERSONA_LICENCES[l.id]);
          if (f.profile.synthetic && !licences.length) continue;
          out.push(entry(f.profile, licences));
        }
        if (!cancelled) setEntries(out);
      })
      .catch((e) => { if (!cancelled) setError((e as Error).message); });
    return () => { cancelled = true; };
  }, []);
  return { entries, error };
}

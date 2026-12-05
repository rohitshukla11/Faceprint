/**
 * Do-not list: what a creator's face must never be used for. Stored off-chain
 * as a small JSON document; the licence holds its URI and keccak256 hash, so a
 * service can prove it read the list the creator signed up to. A service that
 * cannot read the list, or whose copy does not match the hash, must refuse.
 */
import { keccak256, toBytes, toHex, type Hex } from "viem";
import { base64ToBytes, utf8ToBase64 } from "./b64.js";

export const DNL_CATEGORIES = {
  politics: ["politics", "political", "election", "elections", "vote", "voting", "campaign", "politician", "party", "president", "prime minister", "minister", "senator", "parliament", "congress", "referendum"],
  alcohol: ["alcohol", "alcoholic", "beer", "wine", "vodka", "whisky", "whiskey", "rum", "gin", "tequila", "liquor", "cocktail", "brewery", "spirits", "champagne"],
  gambling: ["gambling", "gamble", "casino", "bet", "bets", "betting", "poker", "slots", "lottery", "sportsbook", "roulette", "blackjack"],
  minors: ["child", "children", "kid", "kids", "teen", "teens", "teenager", "minor", "minors", "toddler", "baby", "schoolchildren"],
  tobacco: ["tobacco", "cigarette", "cigarettes", "cigar", "vape", "vaping", "nicotine", "smoking"],
  weapons: ["weapon", "weapons", "gun", "guns", "rifle", "pistol", "firearm", "ammunition"],
  adult: ["nude", "nudity", "explicit", "sexual", "porn", "lingerie"],
} as const;
export type DnlCategory = keyof typeof DNL_CATEGORIES;

export interface DoNotList {
  v: 1;
  categories: DnlCategory[];
  /** extra words or phrases, matched whole-word and case-insensitive */
  keywords: string[];
}

/** Canonical bytes: fixed key order, sorted, lower-cased. */
export function encodeDoNotList(list: Omit<DoNotList, "v">): { json: string; uri: string; hash: Hex } {
  const doc: DoNotList = {
    v: 1,
    categories: [...new Set(list.categories)].sort(),
    keywords: [...new Set(list.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean))].sort(),
  };
  const json = JSON.stringify(doc);
  return { json, uri: `data:application/json;base64,${utf8ToBase64(json)}`, hash: keccak256(toBytes(json)) };
}

export function parseDoNotList(json: string): DoNotList {
  const d = JSON.parse(json) as DoNotList;
  if (d.v !== 1 || !Array.isArray(d.categories) || !Array.isArray(d.keywords)) throw new Error("not a v1 do-not list");
  for (const c of d.categories) if (!(c in DNL_CATEGORIES)) throw new Error(`unknown do-not-list category: ${c}`);
  return d;
}

/** Bytes of a do-not-list URI. data: URIs inline; http(s) is fetched (ipfs:// via a gateway). */
export async function readDoNotListUri(uri: string, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  if (uri.startsWith("data:")) {
    const comma = uri.indexOf(",");
    if (comma < 0) throw new Error("bad data: URI");
    const meta = uri.slice(5, comma), body = uri.slice(comma + 1);
    return meta.endsWith(";base64") ? base64ToBytes(body) : new TextEncoder().encode(decodeURIComponent(body));
  }
  const url = uri.startsWith("ipfs://") ? `https://ipfs.io/ipfs/${uri.slice(7)}` : uri;
  if (!/^https?:\/\//.test(url)) throw new Error(`unsupported do-not-list URI: ${uri.slice(0, 40)}`);
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`do-not list fetch failed: ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > 64 * 1024) throw new Error("do-not list too large");
  return buf;
}

/** Read the list and check it against the on-chain hash. Throws if either fails. */
export async function loadDoNotList(uri: string, expectedHash: Hex, fetchImpl?: typeof fetch): Promise<DoNotList> {
  const bytes = await readDoNotListUri(uri, fetchImpl);
  const got = keccak256(bytes);
  if (got.toLowerCase() !== expectedHash.toLowerCase()) throw new Error(`do-not list hash mismatch (${got} != ${expectedHash})`);
  return parseDoNotList(new TextDecoder().decode(bytes));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every list entry the prompt hits: whole words/phrases, case-insensitive. */
export function promptViolations(prompt: string, list: DoNotList): { category: string; term: string }[] {
  const hits: { category: string; term: string }[] = [];
  const text = prompt.toLowerCase();
  const test = (term: string) => new RegExp(`(^|[^a-z0-9])${escape(term.toLowerCase())}([^a-z0-9]|$)`).test(text);
  for (const c of list.categories) for (const term of DNL_CATEGORIES[c]) if (test(term)) hits.push({ category: c, term });
  for (const k of list.keywords) if (test(k)) hits.push({ category: "keyword", term: k });
  return hits;
}

export const promptHashOf = (prompt: string): Hex => keccak256(toHex(prompt));

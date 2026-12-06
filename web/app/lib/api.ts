import { SERVICE_URL } from "./config";

const TOKEN_KEY = (a: string) => `faceprint:token:${a.toLowerCase()}`;
/** The token's own expiry (unix seconds), read from its signed body; undefined if unreadable. */
const expiryOf = (token: string) => {
  try { return (JSON.parse(atob(token.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/"))) as { x?: number }).x; } catch { return undefined; }
};
const addressOf = (token: string) => {
  try { return (JSON.parse(atob(token.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/"))) as { a?: string }).a; } catch { return undefined; }
};

/** This tab's sign-in for `a`, or undefined once it has expired (then it is dropped, and Sign in shows again). */
export const savedToken = (a?: string) => {
  if (!a || typeof window === "undefined") return undefined;
  const t = sessionStorage.getItem(TOKEN_KEY(a)) ?? undefined;
  if (t && (expiryOf(t) ?? 0) <= Date.now() / 1000 + 30) { sessionStorage.removeItem(TOKEN_KEY(a)); return undefined; }
  return t;
};

/** Sign in: the wallet signs the service's challenge; the service answers with an 8-hour token. */
export async function login(address: string, sign: (message: string) => Promise<string>) {
  const ch = await (await fetch(`${SERVICE_URL}/auth/challenge?address=${address}`)).json();
  const signature = await sign(ch.message);
  const r = await fetch(`${SERVICE_URL}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address, issuedAt: ch.issuedAt, nonce: ch.nonce, signature }) });
  const b = await r.json();
  if (!r.ok) throw new Error(b.error ?? "login failed");
  sessionStorage.setItem(TOKEN_KEY(address), b.token);
  window.dispatchEvent(new Event(TOKEN_EVENT));
  return b.token as string;
}

/** Fired when this tab signs in or out, so the header and the page agree. */
export const TOKEN_EVENT = "faceprint:token";
export function forgetToken(address?: string) {
  if (!address) return;
  sessionStorage.removeItem(TOKEN_KEY(address));
  window.dispatchEvent(new Event(TOKEN_EVENT));
}

export async function api<T = any>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const { token, ...rest } = init;
  const r = await fetch(`${SERVICE_URL}${path}`, {
    ...rest,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(rest.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  // the service no longer accepts this sign-in (expired, or its key changed): drop it so the page asks to sign in again
  if (r.status === 401 && token) forgetToken(addressOf(token));
  if (!r.ok) throw Object.assign(new Error(b.reason ?? b.error ?? `${r.status}`), { status: r.status, body: b });
  return b as T;
}

/** POST that answers with server-sent events (the managed agent's live render steps). */
export async function sse(path: string, body: unknown, token: string, on: (event: string, data: any) => void) {
  const r = await fetch(`${SERVICE_URL}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  if (r.status === 401) { forgetToken(addressOf(token)); throw new Error("Your sign-in expired: sign in again"); }
  if (!r.ok || !r.body) throw new Error(`${r.status}`);
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = /^event: (.*)$/m.exec(chunk)?.[1] ?? "message";
      const data = chunk.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
      if (data) on(event, JSON.parse(data));
    }
  }
}

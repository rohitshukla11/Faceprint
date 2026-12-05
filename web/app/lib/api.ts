import { SERVICE_URL } from "./config";

const TOKEN_KEY = (a: string) => `faceprint:token:${a.toLowerCase()}`;
export const savedToken = (a?: string) => (a && typeof window !== "undefined" ? sessionStorage.getItem(TOKEN_KEY(a)) ?? undefined : undefined);

/** Sign in: the wallet signs the service's challenge; the service answers with a 1-hour token. */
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
  if (!r.ok) throw Object.assign(new Error(b.reason ?? b.error ?? `${r.status}`), { status: r.status, body: b });
  return b as T;
}

/** POST that answers with server-sent events (the managed agent's live render steps). */
export async function sse(path: string, body: unknown, token: string, on: (event: string, data: any) => void) {
  const r = await fetch(`${SERVICE_URL}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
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

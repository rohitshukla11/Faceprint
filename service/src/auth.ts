/**
 * Account login for the dashboard and the managed-agent API: the account signs
 * a short challenge (loginMessage) with its wallet; the service answers with an
 * HMAC bearer token for that address (8 hours). No passwords, no stored sessions.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { loginMessage } from "@faceprint/chain";
import { verifyMessage, type Address, type Hex } from "viem";

/** how long a dashboard sign-in lasts (long enough for a demo; per browser tab) */
export const TOKEN_TTL_SECONDS = 8 * 3600;

export class Auth {
  constructor(private readonly secret: Buffer, private readonly chainId: number, private readonly now: () => number = Date.now) {}

  challenge(address: Address) {
    const issuedAt = Math.floor(this.now() / 1000);
    const nonce = randomBytes(12).toString("hex");
    return { message: loginMessage({ address, chainId: this.chainId, issuedAt, nonce }), issuedAt, nonce };
  }

  /** Verifies a signed challenge (max 10 minutes old) and returns a bearer token. */
  async login(a: { address: Address; issuedAt: number; nonce: string; signature: Hex }): Promise<string | undefined> {
    if (Math.abs(this.now() / 1000 - a.issuedAt) > 600 || !/^[0-9a-f]{24}$/.test(a.nonce)) return undefined;
    const message = loginMessage({ address: a.address, chainId: this.chainId, issuedAt: a.issuedAt, nonce: a.nonce });
    const ok = await verifyMessage({ address: a.address, message, signature: a.signature }).catch(() => false);
    if (!ok) return undefined;
    const body = Buffer.from(JSON.stringify({ a: a.address.toLowerCase(), x: Math.floor(this.now() / 1000) + TOKEN_TTL_SECONDS })).toString("base64url");
    return `${body}.${createHmac("sha256", this.secret).update(body).digest("base64url")}`;
  }

  /** The address behind a bearer token, or undefined. */
  verify(header: string | undefined): Address | undefined {
    const token = header?.replace(/^Bearer\s+/i, "");
    const [body, mac] = token?.split(".") ?? [];
    if (!body || !mac) return undefined;
    const want = createHmac("sha256", this.secret).update(body).digest();
    const got = Buffer.from(mac, "base64url");
    if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined;
    const p = JSON.parse(Buffer.from(body, "base64url").toString()) as { a: Address; x: number };
    return p.x > this.now() / 1000 ? p.a : undefined;
  }
}

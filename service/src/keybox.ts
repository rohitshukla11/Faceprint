/**
 * Seals managed agents' private keys at rest (AES-256-GCM, key derived from
 * MEDIA_ENCRYPTION_KEY with its own HKDF label). Keys are opened in memory only
 * to sign; they are never returned by any route or written to a log.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { Hex } from "viem";

export class KeyBox {
  private readonly key: Buffer;
  constructor(masterHex: string) {
    const master = Buffer.from(masterHex.replace(/^0x/, ""), "hex");
    if (master.length !== 32) throw new Error("key box needs a 32-byte hex master key");
    this.key = Buffer.from(hkdfSync("sha256", master, "faceprint-agent-keys", "seal", 32));
  }
  seal(secret: Hex, aad: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(Buffer.from(secret.slice(2), "hex")), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
  }
  open(sealed: string, aad: string): Hex {
    const b = Buffer.from(sealed, "base64");
    const d = createDecipheriv("aes-256-gcm", this.key, b.subarray(0, 12));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(b.subarray(12, 28));
    return `0x${Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("hex")}`;
  }
}

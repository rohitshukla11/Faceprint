/**
 * Account login + creator reference-photo routes.
 *
 *   GET  /auth/challenge?address=0x…        → { message, issuedAt, nonce }
 *   POST /auth/login {address, issuedAt, nonce, signature} → { token }
 *   POST /media/:licenceId {images:[{mime,base64}], timestamp, signature}
 *        consent: the licence's creator signs consentMessage(terms, image hashes)
 *   GET  /media/:licenceId                 (creator bearer token) → items + 5-minute private links
 *   GET  /media/file/:token                → bytes (no-store); dies on purge
 *   POST /media/:licenceId/revoked         → purge now if the licence is revoked on-chain
 *
 * Revocation: renders of a revoked licence are refused by the registry; in
 * addition the reference photos are deleted by purge(), triggered by the
 * dashboard right after the revoke tx, by any refused render, and by
 * watchRevocations() every 20 s.
 */
import type { Hono } from "hono";
import { consentMessage, consentTerms, FORMAT, mediaHash, NETWORKS, parseDoNotList, readDoNotListUri } from "@faceprint/chain";
import { verifyMessage, type Address, type Hex } from "viem";
import type { ServiceChain } from "./chain.js";
import type { ServiceConfig } from "./config.js";
import type { Auth } from "./auth.js";
import { MAX_MEDIA_PER_LICENCE, type MediaVault } from "./media.js";
import type { Store } from "./store.js";

const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const FORMAT_NAMES = Object.entries(FORMAT) as [string, number][];

export async function licenceTerms(chain: ServiceChain, config: ServiceConfig, licenceId: bigint) {
  const l = await chain.getLicence(licenceId);
  const net = NETWORKS[config.chain];
  let doNotList: string[] = [];
  try {
    const dnl = parseDoNotList(new TextDecoder().decode(await readDoNotListUri(l.doNotListURI)));
    doNotList = [...dnl.categories, ...dnl.keywords];
  } catch { /* shown as "(unreadable)" below */ doNotList = ["(do-not list unreadable)"]; }
  const token = eq(l.token, net.token.address) ? net.token : { symbol: "tokens", decimals: 6 };
  return {
    licence: l,
    terms: consentTerms({
      licenceId, priceAtomic: l.pricePerRender, tokenSymbol: token.symbol, decimals: token.decimals, cap: l.renderCap,
      formats: FORMAT_NAMES.filter(([, bit]) => (l.formats & bit) !== 0).map(([n]) => n), doNotList, expiry: l.expiry,
    }),
  };
}

/** Account login (dashboard): sign a challenge, get a 1-hour bearer token. */
export function mountAuth(app: Hono, auth: Auth) {
  app.get("/auth/challenge", (c) => {
    const address = c.req.query("address");
    if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address)) return c.json({ error: "address required" }, 400);
    return c.json(auth.challenge(address as Address));
  });
  app.post("/auth/login", async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const token = await auth.login(b);
    return token ? c.json({ token, address: (b.address as string).toLowerCase() }) : c.json({ error: "bad_signature" }, 401);
  });
}

export function mountMedia(app: Hono, d: { config: ServiceConfig; chain: ServiceChain; store: Store; media: MediaVault; auth: Auth; now?: () => number; revokeRetries?: number; retryDelayMs?: number }) {
  const { config, chain, media, auth, store } = d;
  const now = d.now ?? Date.now;
  const chainId = NETWORKS[config.chain].chainId;

  /** Plain-English consent text for a licence (shown before upload, signed with the images). */
  app.get("/licences/:id/terms", async (c) => {
    const id = BigInt(c.req.param("id"));
    const { licence, terms } = await licenceTerms(chain, config, id);
    return c.json({ licenceId: id.toString(), creator: licence.creator, revoked: licence.revoked, terms });
  });

  app.post("/media/:id", async (c) => {
    const licenceId = BigInt(c.req.param("id"));
    const b = (await c.req.json().catch(() => ({}))) as { images?: { mime: string; base64: string }[]; timestamp?: number; signature?: Hex };
    if (!b.images?.length || b.images.length > MAX_MEDIA_PER_LICENCE || !b.signature || !b.timestamp) return c.json({ error: "bad_request", reason: `1-${MAX_MEDIA_PER_LICENCE} images, timestamp and signature required` }, 400);
    if (Math.abs(now() / 1000 - b.timestamp) > 600) return c.json({ error: "consent_expired", reason: "sign again: consent must be under 10 minutes old" }, 400);
    const { licence, terms } = await licenceTerms(chain, config, licenceId);
    if (licence.revoked) return c.json({ error: "revoked" }, 403);
    if (Number(licence.expiry) < now() / 1000) return c.json({ error: "expired" }, 403);
    const images = b.images.map((i) => ({ mime: i.mime, bytes: new Uint8Array(Buffer.from(i.base64, "base64")) }));
    const imageHashes = images.map((i) => mediaHash(i.bytes));
    const message = consentMessage({ licenceId, terms, imageHashes, timestamp: b.timestamp, chainId });
    const ok = await verifyMessage({ address: licence.creator, message, signature: b.signature }).catch(() => false);
    if (!ok) return c.json({ error: "consent_not_signed_by_creator" }, 403);
    const items = [];
    try {
      for (const i of images) items.push(await media.put(licenceId, i.bytes, i.mime));
    } catch (e) {
      return c.json({ error: "bad_media", reason: (e as Error).message }, 400);
    }
    await store.log("consents", { licenceId: licenceId.toString(), creator: licence.creator, terms, imageHashes, timestamp: b.timestamp, signature: b.signature });
    return c.json({ ok: true, items: items.map(({ id, sha256, mime, bytes }) => ({ id, sha256, mime, bytes })) });
  });

  app.get("/media/file/:token", async (c) => {
    const r = await media.resolveLink(c.req.param("token"));
    const file = r && (await media.get(r.licenceId, r.id));
    if (!file) return c.json({ error: "gone" }, 404);
    return c.body(Buffer.from(file.bytes), 200, { "content-type": file.mime, "cache-control": "private, no-store", "x-robots-tag": "noindex" });
  });

  app.get("/media/:id", async (c) => {
    const licenceId = BigInt(c.req.param("id"));
    const who = auth.verify(c.req.header("authorization"));
    const licence = await chain.getLicence(licenceId);
    if (!who || !eq(who, licence.creator)) return c.json({ error: "creator_only" }, 403);
    const items = await media.list(licenceId);
    return c.json({ items: await Promise.all(items.map(async (m) => ({ ...m, link: `/media/file/${await media.link(licenceId, m.id)}` }))) });
  });

  app.post("/media/:id/revoked", async (c) => {
    const licenceId = BigInt(c.req.param("id"));
    // called right after the revoke tx: give a lagging RPC node a few seconds to see it
    let licence = await chain.getLicence(licenceId);
    for (let i = 0; !licence.revoked && i < (d.revokeRetries ?? 6); i++) {
      await new Promise((r) => setTimeout(r, d.retryDelayMs ?? 1500));
      licence = await chain.getLicence(licenceId);
    }
    if (!licence.revoked) return c.json({ purged: false, reason: "licence is not revoked on-chain" }, 409);
    return c.json({ purged: true, ...(await media.purge(licenceId, "revoked")) });
  });
}

/** Polls licences that hold media; purges any that were revoked on-chain. */
export function watchRevocations(d: { chain: ServiceChain; media: MediaVault; intervalMs?: number; log?: (m: string) => void }) {
  const log = d.log ?? console.log;
  const tick = async () => {
    for (const id of await d.media.licences()) {
      try {
        const l = await d.chain.getLicence(BigInt(id));
        if (l.revoked) {
          const r = await d.media.purge(BigInt(id), "revoked (watcher)");
          log(`licence #${id} revoked: deleted ${r.deleted} reference photo(s)`);
        }
      } catch (e) { log(`revocation watcher: licence #${id}: ${(e as Error).message}`); }
    }
  };
  const t = setInterval(tick, d.intervalMs ?? 20_000);
  t.unref?.();
  return { tick, stop: () => clearInterval(t) };
}

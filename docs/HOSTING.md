# Hosting: one link

The website and the render service run in **one container** behind one public
URL.

| Path | Served by |
|---|---|
| `https://<site>/` | the website (Next.js, on `$PORT`) |
| `https://<site>/api/*` | the website forwards it **unchanged** to the service (Hono, `127.0.0.1:8402`, `BASE_PATH=/api`) |

Agents call `https://<site>/api/render` and sign that exact path. The prefix
is never stripped. Media links and the x402 `resource` include `/api`. The
browser calls the same origin, so it needs no cross-origin access. The service
listens only on loopback, so `/api` is the only way in.

- **Build:** the repo-root `Dockerfile` builds the website and the service.
  - Defaults: Celo mainnet, images only (`VIDEO_ENABLED=0`, `VIDEO_REAL=0`), injected wallets only (no WalletConnect). The live deployment turns real video on (see below).
- **Start:** `docker/start.sh` runs both processes. If either one exits, it stops the other and exits non-zero, so the host restarts the container.
- **State:** photos, receipts, quotas and the daily spending caps live on **`/data`**, a persistent disk.
- **Receipt seed:** `deployments/mainnet-receipts.json` holds the public receipt labels. A fresh disk loads them, so Verify shows receipts #1 and #2 in full.

## Runtime environment

Only these secrets go to the host. Run `scripts/render-env.sh` to write them
to `.env.render`; the file is gitignored, has mode 600, and the script never
prints a value. Then paste the file into Render with **Add from .env**.

| Variable | Read from | Why the container needs it |
|---|---|---|
| `SERVICE_PRIVATE_KEY` | `.env.celo.keys` | the service's own key: ERC-8004 #10302, x402 PayTo, pays the gas for `settleDirect` and `settle` |
| `MEDIA_ENCRYPTION_KEY` | `.env.celo.keys` | encrypts reference photos and managed agents' keys on `/data` |
| `CELO_RPC_URL` | `.env.celo.keys` | private RPC; used only server-side |
| `X402_FACILITATOR_API_KEY` | `.env` | settles the x402 `exact` scheme through `api.x402.celo.org` |
| `GEMINI_API_KEY` | `.env.celoSepolia.keys` | image model, capped at 20 images and $1 per UTC day |
| `RENDER_REAL=1` | (plain value) | turns real images on; the image itself defaults to the mock renderer |
| `BRAND_AGENT_SELF_KEY` | `.self/brand-agent.mainnet.session.json` | the brand agent's Self key (Self #269). On start, the service checks on-chain that the key is a Self agent of the brand agent's owner, then seals it into `/data` and drops it from its environment. The Brand tab can then brief that agent, which pays x402 `exact` from its own USDT (no Altana session needed) |

The following never go to the host:
- the deployer key;
- the account holder's personal key (`USER_PRIVATE_KEY`);
- the Altana admin and session keys;
- the anon-bot key;
- any Sepolia key except `GEMINI_API_KEY`.

These are set in the image and need no change:
- `FACEPRINT_CHAIN=celo`, `FACEPRINT_MAINNET=confirm`;
- `BASE_PATH=/api`;
- `DATA_DIR=/data`, `MEDIA_DIR=/data/media`;
- `VIDEO_ENABLED=1`, `VIDEO_REAL=1` on the live site: real video, at most 8 videos and $3 of generation spend per UTC day (hard limits in `service/src/video.ts`);
- `SEED_BRAND_AGENT=0`;
- `PORT=10000`;
- `ATTRIBUTION_CODE`, which is public.

Render supplies `RENDER_EXTERNAL_URL`, from which the service derives its
public URL (`<url>/api`).

## Local check (before any hosting)

```bash
scripts/render-env.sh
docker build -t faceprint .
docker run -p 10010:10000 --env-file .env.render -v faceprint-check:/data faceprint
# website: http://localhost:10010   health: http://localhost:10010/api/health
FACEPRINT_CHAIN=celo pnpm --filter @faceprint/agent render -- --as anon  --licence 1 --format 9:16 --prompt "a running club ad" --url http://localhost:10010/api              # 403
FACEPRINT_CHAIN=celo pnpm --filter @faceprint/agent render -- --as brand --pay quote --licence 1 --format 9:16 --prompt "…" --url http://localhost:10010/api  # 402, nothing paid
```

Measured on 7 Dec 2026: the container used about 220 MiB at idle.
- The image contains no `.env*`, `.self/`, `.agent/` or key files.
- Both processes run as `node`.
- When the service process was killed, the container exited.

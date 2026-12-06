# Faceprint on one origin: the website (Next.js, on $PORT) and the render service (Hono, 127.0.0.1:8402)
# run in one container. The website forwards /api/* to the service unchanged, so agents sign and call
# <site>/api/render and the browser needs no cross-origin access.
#
#   docker build -t faceprint .
#   docker run -p 10000:10000 --env-file <runtime env file> -v faceprint-data:/data faceprint
#
# Celo mainnet by default. Photos, receipts and quota state live on /data (a persistent disk).
# Secrets come only from the runtime environment, never from the image (.dockerignore drops every .env*):
#   SERVICE_PRIVATE_KEY, MEDIA_ENCRYPTION_KEY, CELO_RPC_URL, X402_FACILITATOR_API_KEY, GEMINI_API_KEY
# RENDER_REAL=1 (billable, capped at 20 images and $1 a day) is a runtime switch; the image defaults to mock.
FROM node:22.23-slim

ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@12.10.1 && rm -rf /root/.npm

WORKDIR /app
# manifests first for layer caching
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/chain/package.json packages/chain/
COPY agent/package.json agent/
COPY service/package.json service/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --filter "@faceprint/service..." --filter "@faceprint/web..."

COPY packages/chain packages/chain
COPY agent agent
COPY service/src service/src
COPY service/tsconfig.json service/
COPY web web
# public records only: registry address, agent ids, licences and receipt labels
COPY deployments deployments

# build-time switches, public. ATTRIBUTION_CODE is the ERC-8021 tag every transaction carries (public on-chain).
ARG ATTRIBUTION_CODE=celo_ec48d82b2245
ARG VIDEO_ENABLED=0
ENV FACEPRINT_CHAIN=celo FACEPRINT_MAINNET=confirm ATTRIBUTION_CODE=$ATTRIBUTION_CODE VIDEO_ENABLED=$VIDEO_ENABLED \
    FACEPRINT_SERVICE_URL=/api SERVICE_INTERNAL_URL=http://127.0.0.1:8402 WALLETCONNECT_PROJECT_ID=
# the browser calls /api; Next forwards it to the service in this container. No WalletConnect: injected wallets only.
RUN cd web && pnpm build

ENV NODE_ENV=production PORT=10000 BASE_PATH=/api DATA_DIR=/data MEDIA_DIR=/data/media \
    SEED_BRAND_AGENT=0 VIDEO_REAL=0 RENDER_REAL=0
RUN mkdir -p /data && chown node:node /data
COPY docker/start.sh docker/start.sh
EXPOSE 10000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# starts as root only to hand a fresh disk to the node user, then drops privileges (docker/start.sh)
CMD ["bash", "/app/docker/start.sh"]

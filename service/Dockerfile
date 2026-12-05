# Faceprint render service. Build from the repo root (workspace packages are shared):
#   docker build -f service/Dockerfile -t faceprint-service .
#   docker run -p 8402:8402 --env-file service.env -v faceprint-data:/data faceprint-service
# Secrets come from the environment at run time, never from the image:
#   SERVICE_PRIVATE_KEY, ATTRIBUTION_CODE, [X402_FACILITATOR_API_KEY], [UPSTASH_REDIS_REST_URL/TOKEN]
# The mock renderer is the default; RENDER_REAL=1 + GEMINI_API_KEY is billable and capped.
FROM node:22.23-slim

ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN npm install -g pnpm@12.10.1 && rm -rf /root/.npm

WORKDIR /app
# manifests first for layer caching
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/chain/package.json packages/chain/
COPY service/package.json service/
RUN pnpm install --frozen-lockfile --filter "@faceprint/service..."

COPY packages/chain/src packages/chain/src
COPY packages/chain/tsconfig.json packages/chain/
COPY service/src service/src
COPY service/tsconfig.json service/
# public deployment records (registry address, agent ids); no secrets in them
COPY deployments deployments

ENV NODE_ENV=production FACEPRINT_CHAIN=celoSepolia PORT=8402 DATA_DIR=/data
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 8402
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
WORKDIR /app/service
CMD ["node", "--import", "tsx", "src/index.ts"]

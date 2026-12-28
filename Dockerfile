FROM node:22-bookworm-slim AS builder

ARG DEPLOY_COMMIT_SHA=local
ARG DEPLOY_VERSION=0.0.0
ARG DEPLOY_TIMESTAMP=""

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock ./
COPY --from=oven/bun:1-slim /usr/local/bin/bun /usr/local/bin/bun
RUN bun install --frozen-lockfile || npm install --legacy-peer-deps --no-audit --no-fund

COPY . .
RUN npm run build && node deploy/generate-artifact-manifest.mjs

FROM node:22-bookworm-slim AS runner

ARG DEPLOY_COMMIT_SHA=local
ARG DEPLOY_VERSION=0.0.0
ARG DEPLOY_TIMESTAMP=""

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV DEPLOY_COMMIT_SHA=${DEPLOY_COMMIT_SHA}
ENV DEPLOY_VERSION=${DEPLOY_VERSION}
ENV DEPLOY_TIMESTAMP=${DEPLOY_TIMESTAMP}

RUN apt-get update && apt-get install -y --no-install-recommends python3 \
  && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/package.json ./
COPY --from=builder /app/bun.lock ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server ./server
COPY --from=builder /app/shared ./shared
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/quant_core ./quant_core
COPY --from=builder /app/deploy ./deploy
COPY --from=builder /app/requirements.txt ./requirements.txt
COPY --from=builder /app/requirements-ml-cpu.txt ./requirements-ml-cpu.txt
COPY --from=builder /app/artifacts/build-manifest.json ./artifacts/build-manifest.json
COPY --from=builder /app/firebase-applet-config.json ./firebase-applet-config.json
COPY --from=builder /app/public ./public

RUN mkdir -p /app/data/uploads /app/data/backups && chown -R node:node /app/data

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/readyz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "server.ts"]

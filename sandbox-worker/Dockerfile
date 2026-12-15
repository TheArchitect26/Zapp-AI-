FROM node:22-bookworm-slim

WORKDIR /worker

RUN apt-get update && apt-get install -y --no-install-recommends python3 \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /sandbox-sock \
  && chown -R 65534:65534 /worker /sandbox-sock

COPY sandbox-worker/server.ts ./server.ts

USER 65534:65534

ENV NODE_ENV=production

CMD ["node", "--experimental-strip-types", "server.ts"]

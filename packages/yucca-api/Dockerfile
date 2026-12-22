# yucca-api Docker image
# Built on/for Alpine Linux
#
# mise is used as a command runner only
# node.js & pnpm pinned in image =(
#   (node.js 26 will remove yarn v1 fixing corepack install)
#
# References:
# ===========
# https://docs.nestjs.com/deployment
# https://mise.jdx.dev/mise-cookbook/docker.html
# https://github.com/nodejs/docker-node/blob/main/docs/BestPractices.md
# https://pnpm.io/cli/deploy

ARG ALPINE_VERSION=3.24
# Pinned alpine runtime base. NOTE: this digest is alpine:3.23's, so it must NOT
# be appended to the node/golang base tags (which reuse ${ALPINE_VERSION}).
ARG ALPINE_IMAGE=alpine:3.24@sha256:294b683cb724975bec92580e1e685676bd4b50bda910ddb8c51d4cabeaec77e6

# Manifest stage: strips everything except package.jsons + workspace files so
# the pnpm-install layer below is cached on lockfile/manifest changes only.
FROM ${ALPINE_IMAGE} AS manifests
WORKDIR /src
COPY . ./
RUN find . -type d -name node_modules -prune -exec rm -rf {} + && \
    find . -type f \
      ! -name 'package.json' \
      ! -name 'pnpm-lock.yaml' \
      ! -name 'pnpm-workspace.yaml' \
      ! -name '.npmrc' \
      -delete && \
    find . -type d -empty -delete

FROM node:26.15.1-alpine${ALPINE_VERSION}@sha256:dd6f241b9c59c6b93629e3b597f4581a834bce342b9834a68cd6cb264abe113f AS dev
WORKDIR /app
RUN apk add --no-cache bash && npm install -g pnpm@10.28.1
ENV NODE_ENV="development"

# 1. Install deps — cached unless lockfile or any package.json changes
COPY --from=manifests /src ./
RUN pnpm install --frozen-lockfile

# 2. Copy sources, build workspace libs yucca-api imports at runtime
COPY . ./
RUN pnpm --filter @common/server build && pnpm --filter @common/emails build

EXPOSE 3020
CMD ["pnpm", "--filter", "yucca-api", "start:dev"]

FROM dev AS dev-admin
EXPOSE 3030
CMD ["pnpm", "--filter", "yucca-api", "start:admin:dev"]

FROM dev AS dev-worker
EXPOSE 3040
CMD ["pnpm", "--filter", "yucca-api", "start:worker:dev"]

FROM node:26.15.1-alpine${ALPINE_VERSION}@sha256:dd6f241b9c59c6b93629e3b597f4581a834bce342b9834a68cd6cb264abe113f AS builder
WORKDIR /build-stage
COPY . ./

RUN apk add --no-cache curl bash

SHELL ["/bin/bash", "-o", "pipefail", "-c"]
ENV MISE_DATA_DIR="/mise"
ENV MISE_CONFIG_DIR="/mise"
ENV MISE_CACHE_DIR="/mise/cache"
ENV MISE_INSTALL_PATH="/usr/local/bin/mise"
ENV MISE_TASK_RUN_AUTO_INSTALL=false
ENV PATH="/mise/shims:$PATH"
ENV NODE_ENV="production"

RUN npm install -g pnpm@10.28.1
RUN curl https://mise.run | sh
RUN mise trust
RUN pnpm i --frozen-lockfile
RUN mise //packages/yucca-api:build
RUN pnpm --filter yucca-api deploy /deploy --prod --legacy

FROM ${ALPINE_IMAGE} AS runtime

WORKDIR /usr/src/app

RUN apk add --no-cache libstdc++ libatomic dumb-init \
    && addgroup -g 1000 node && adduser -u 1000 -G node -s /bin/sh -D node \
    && chown node:node ./
COPY --from=builder /usr/local/bin/node /usr/local/bin/
COPY --from=builder /usr/local/bin/docker-entrypoint.sh /usr/local/bin/
ENTRYPOINT ["docker-entrypoint.sh"]
USER node

COPY --from=builder /deploy ./

ENV NODE_ENV="production"

FROM runtime AS admin
EXPOSE 3030
CMD ["dumb-init", "node", "dist/admin"]

# Baked in, so that the worker needs no third party to start and no address leaves it. The monthly files have no
# "latest" alias and appear some time after the month starts. Without them every origin is "unknown".
#
# Contains information from the DB-IP Lite databases, licensed CC BY 4.0 <https://db-ip.com/db/lite.php>.
FROM ${ALPINE_IMAGE} AS geoip
RUN apk add --no-cache curl
RUN set -eu; \
    mkdir /geoip; \
    this_month=$(date -u +%Y-%m); \
    last_month=$(date -u -d "@$(( $(date -u -d "$this_month-01 00:00" +%s) - 86400 ))" +%Y-%m); \
    for name in country asn; do \
      for month in "$this_month" "$last_month"; do \
        curl -fsS --retry 3 -o /tmp/db.gz "https://download.db-ip.com/free/dbip-$name-lite-$month.mmdb.gz" \
          && gunzip -c /tmp/db.gz > "/geoip/$name.mmdb" && break; \
        rm -f "/geoip/$name.mmdb"; \
      done; \
    done; \
    ls -l /geoip

FROM runtime AS worker
COPY --from=geoip /geoip /etc/yucca/geoip
EXPOSE 3040
CMD ["dumb-init", "node", "dist/worker"]

FROM runtime AS api
EXPOSE 3020
CMD ["dumb-init", "node", "dist/main"]

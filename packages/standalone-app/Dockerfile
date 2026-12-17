ARG ALPINE_IMAGE=alpine:3.24@sha256:294b683cb724975bec92580e1e685676bd4b50bda910ddb8c51d4cabeaec77e6
ARG RESTIC_IMAGE=ghcr.io/futo-org/restic:sha-520db2d@sha256:663297c5a713409a7ea86722f069f62014325e86f4d8255325e8d3682b434757
ARG GOLANG_IMAGE=golang:1.27.5-alpine3.24@sha256:b06f2e2c1335c73a9a528db388690cf5190e2d93d1352bfe962ddd2cfc21b968

FROM amd64/node:26.15.1-alpine3.24@sha256:6a1f1c7fc7bc6951222e91d92f7495652d7eaea1188c3adc39bc3f82aa7ee061 AS node-amd64
FROM arm64v8/node:26.15.1-alpine3.24@sha256:c09ba67781af8031539764a253e37e5ae7c91307afdf45b6744897d5d3e56638 AS node-arm64
FROM node-${TARGETARCH} AS node-base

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

FROM ${RESTIC_IMAGE} AS restic

FROM ${GOLANG_IMAGE} AS proxy
WORKDIR /src
COPY packages/restic-proxy/go.mod packages/restic-proxy/go.sum ./
RUN go mod download
COPY packages/restic-proxy/ ./
RUN CGO_ENABLED=0 go build -o /restic-proxy .

FROM node-base AS builder
WORKDIR /build-stage
ENV PNPM_HOME=/pnpm-store
RUN apk add --no-cache bash python3 build-base && \
    npm install --global pnpm@10.28.1 && \
    pnpm config set store-dir "$PNPM_HOME"

COPY --from=manifests /src ./
RUN --mount=type=cache,id=pnpm-standalone,target=/pnpm-store \
    pnpm install --frozen-lockfile

COPY . ./
RUN --mount=type=cache,id=pnpm-standalone,target=/pnpm-store \
    pnpm --filter @futo-org/backups-api-client build && \
    pnpm --filter @futo-org/backups-orchestrator-api build && \
    pnpm --filter @futo-org/backups-orchestrator-ui build && \
    NODE_ENV=production pnpm --filter @futo-org/backups-standalone build && \
    pnpm --filter @futo-org/backups-standalone deploy /deploy --prod --legacy

FROM ${ALPINE_IMAGE}

WORKDIR /app

RUN apk add --no-cache libstdc++ libatomic dumb-init su-exec \
    && addgroup -g 1000 node && adduser -u 1000 -G node -s /bin/sh -D node

COPY --from=builder /usr/local/bin/node /usr/local/bin/
COPY --from=restic /usr/bin/restic /usr/local/bin/
COPY --from=proxy /restic-proxy /usr/local/bin/
COPY --from=builder /deploy ./
COPY --chmod=0755 packages/standalone-app/docker-entrypoint.sh /usr/local/bin/

# orchestration-api silently falls back to direct restic when restic-proxy is
# not an executable on PATH. An invalid LOG_LEVEL exits 3 before binding, so
# this proves the binary runs on this platform without starting the proxy.
RUN LOG_LEVEL=invalid restic-proxy; [ $? -eq 3 ]

RUN mkdir -p /data /cache && chown node:node /data /cache /app
VOLUME /data
VOLUME /cache

ENV NODE_ENV="production"
ENV YUCCA_STATE_PATH="/data"
ENV YUCCA_CACHE_PATH="/cache"
ENV YUCCA_UI_PATH="/app/build"
ENV HOST="0.0.0.0"
ENV PORT=22676
ENV YUCCA_RESTIC_ENDPOINTS_LISTEN="0.0.0.0:22677"
EXPOSE 22676 22677

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
    CMD wget -q --spider "http://127.0.0.1:${PORT}/" || exit 1

ENTRYPOINT ["dumb-init", "--", "docker-entrypoint.sh"]
CMD ["node", "dist/main.js"]

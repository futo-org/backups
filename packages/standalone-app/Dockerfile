ARG ALPINE_IMAGE=alpine:3.24@sha256:294b683cb724975bec92580e1e685676bd4b50bda910ddb8c51d4cabeaec77e6
ARG NODE_IMAGE=node:26.15.1-alpine3.24@sha256:dd6f241b9c59c6b93629e3b597f4581a834bce342b9834a68cd6cb264abe113f
ARG RESTIC_IMAGE=ghcr.io/futo-org/restic:sha-520db2d@sha256:663297c5a713409a7ea86722f069f62014325e86f4d8255325e8d3682b434757
ARG GOLANG_IMAGE=golang:1.27.5-alpine3.24@sha256:b06f2e2c1335c73a9a528db388690cf5190e2d93d1352bfe962ddd2cfc21b968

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

FROM ${GOLANG_IMAGE} AS device-builder
WORKDIR /src
RUN apk add --no-cache bash curl build-base perl-utils libimobiledevice-dev libimobiledevice-glue-dev libplist-dev libimobiledevice-progs
ARG PIN=520db2dd422dfb223e974d75866d7e200f2ac0be
RUN curl -fsSL --retry 3 "https://codeload.github.com/futo-org/restic/tar.gz/$PIN" -o source.tgz && \
    echo 'cd9717015a57987fda8531b1fba0335952b7ff66fd1ed0061ece7c1bdfae945c  source.tgz' | sha256sum -c - && \
    mkdir -p .build/device-stream /out && tar xzf source.tgz -C .build/device-stream
COPY packages/macos-app/DeviceStream/ DeviceStream/
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    DeviceStream/build.sh && cp .build/device-stream/device-stream /out/
COPY packages/device-server/ server/
RUN --mount=type=cache,target=/root/.cache/go-build \
    cc -Wall -Wextra -Werror -O2 server/tools/options.c -o /out/device-options $(pkg-config --libs --cflags libimobiledevice-1.0 libplist-2.0) && \
    cd server && CGO_ENABLED=0 go build -trimpath -o /out/devices .

RUN cp -r server/tools/notices /notices && \
    cp .build/device-stream/app/apple_info.h /notices/libimobiledevice-1.4.0-source.txt && \
    apk info -v | sort > /notices/build-packages.txt && \
    cd .build/device-stream/app/vendor && \
    find . -type f \( -name 'LICENSE*' -o -name 'COPYING*' -o -name 'NOTICE*' \) | sort | \
    while IFS= read -r file; do printf '\n%s\n\n' "$file"; cat "$file"; done > /notices/Go-licenses.txt

FROM device-builder AS device-portable
RUN mkdir -p /out/runtime && cd /out/runtime && \
    cp /usr/bin/idevice_id /usr/bin/idevicepair /usr/bin/ideviceinfo /usr/bin/idevicebackup2 . && \
    mv ../device-options ../device-stream . && \
    cp -L /lib/ld-musl-*.so.1 loader && \
    for tool in idevice* device-*; do ldd "$tool" | awk '/=> \/usr\/lib\// || /=> \/lib\// {print $3}'; done | sort -u | xargs -n1 cp -L -t . && \
    ./loader --library-path . ./idevice_id --version
FROM scratch AS device-bundle
COPY --from=device-portable /out/ /
COPY --from=device-portable /notices/ /notices/

FROM ${NODE_IMAGE} AS builder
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

RUN apk add --no-cache libstdc++ libatomic dumb-init su-exec libimobiledevice-progs \
    && addgroup -g 1000 node && adduser -u 1000 -G node -s /bin/sh -D node

COPY --from=builder /usr/local/bin/node /usr/local/bin/
COPY --from=restic /usr/bin/restic /usr/local/bin/
COPY --from=proxy /restic-proxy /usr/local/bin/
COPY --from=device-builder /out/ /usr/local/bin/
COPY --from=device-builder /notices/ /usr/local/share/doc/futo-devices/
COPY --from=builder /deploy ./
COPY --chmod=0755 packages/standalone-app/docker-entrypoint.sh /usr/local/bin/

# orchestration-api silently falls back to direct restic when restic-proxy is
# not an executable on PATH. An invalid LOG_LEVEL exits 3 before binding, so
# this proves the binary runs on this platform without starting the proxy.
RUN LOG_LEVEL=invalid restic-proxy; [ $? -eq 3 ]

RUN mkdir -p /data /cache && chown node:node /data /cache /app
RUN install -d -m 0700 -o node -g node /var/lib/futo-device-keys
VOLUME /var/lib/futo-device-keys
VOLUME /data
VOLUME /cache

ENV NODE_ENV="production"
ENV FUTO_BUNDLED_DEVICES=1
ENV FUTO_DEVICE_KEY_DIR=/var/lib/futo-device-keys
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

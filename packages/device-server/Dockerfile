FROM golang:1.27.5-trixie@sha256:7431b4b97b9492df0caa432bb1ea7f2c82c7018d2f7a19ae682695d521b74ac2 AS go
FROM debian:forky-slim@sha256:6bd3e4bd2fb4da3eb182c2771284c8435312ca9c723ac0890c722337115ed7b3 AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libimobiledevice-utils && apt-get clean

FROM base AS builder
COPY --from=go /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:$PATH GOPATH=/go GOTOOLCHAIN=local
RUN apt-get update && apt-get install -y --no-install-recommends curl build-essential libimobiledevice-dev libimobiledevice-glue-dev libplist-dev pkg-config libdigest-sha-perl && mkdir /out
WORKDIR /src
ARG TARGETARCH
RUN case "$TARGETARCH" in \
    amd64) arch=x86_64; digest=1ee72c2fa39b2d92d0c0691765bddbdc8c926b15d1284025a99214aacfe69da8 ;; \
    arm64) arch=aarch64; digest=59774d836de8238a9b1613855156ea7d2cd383ae05ee3c6fc1bd850570800740 ;; \
    *) exit 1 ;; esac && \
    curl -fsSL --retry 3 "https://github.com/jkcoxson/netmuxd/releases/download/v0.4.4/netmuxd-$arch-unknown-linux-gnu.tar.gz" -o mux.tgz && \
    echo "$digest  mux.tgz" | sha256sum -c - && tar xzf mux.tgz -C /out netmuxd
ARG PIN=520db2dd422dfb223e974d75866d7e200f2ac0be
RUN curl -fsSL --retry 3 "https://codeload.github.com/futo-org/restic/tar.gz/$PIN" -o source.tgz && \
    echo 'cd9717015a57987fda8531b1fba0335952b7ff66fd1ed0061ece7c1bdfae945c  source.tgz' | sha256sum -c - && \
    mkdir -p .build/device-stream && tar xzf source.tgz -C .build/device-stream && \
    cd .build/device-stream/restic-$PIN && CGO_ENABLED=0 go build -trimpath -o /out/restic ./cmd/restic
COPY packages/restic-proxy/ proxy/
RUN cd proxy && CGO_ENABLED=0 go build -trimpath -o /out/restic-proxy .
COPY packages/macos-app/DeviceStream/ DeviceStream/
RUN cd DeviceStream && ./build.sh && cp ../.build/device-stream/device-stream /out/
FROM builder AS tools
COPY packages/device-server/tools/ tools/
RUN cc -Wall -Wextra -Werror -O2 tools/options.c -o /out/device-options $(pkg-config --libs --cflags libimobiledevice-1.0 libplist-2.0)
FROM tools AS test
RUN apt-get update && apt-get install -y --no-install-recommends python3
COPY tools/iphone-backup/tests/server.py tools/iphone-backup/tests/
COPY packages/device-server/ packages/device-server/
ENTRYPOINT ["/src/packages/device-server/tools/check.sh"]
FROM tools AS compile
COPY packages/device-server/ server/
RUN cd server && CGO_ENABLED=0 go build -trimpath -o /out/devices .
FROM base AS mux
COPY --from=builder /out/netmuxd /usr/local/bin/
ENTRYPOINT ["/bin/sh","-c","umask 077 && exec netmuxd --socket-path /mux/usbmuxd --plist-storage /var/lib/lockdown \"$@\" >/dev/null","discovery"]
FROM base AS app
RUN install -d -m 0700 -o 10101 -g 10101 /var/lib/futo-device-keys && mkdir -p /data /exports /mux && chown 10101:10101 /data /exports && ln -sf /mux/usbmuxd /run/usbmuxd
COPY --from=compile /out/devices /out/device-options /out/device-stream /out/restic /out/restic-proxy /usr/local/bin/
ENV HOME=/data
USER 10101:10101
ENTRYPOINT ["devices"]

FROM almalinux:10@sha256:ccf217024b3d5e268cc208d1edb384a1edee6359370cf6ea1ecbc42254e57375
RUN dnf install -y --setopt=install_weak_deps=False \
      binutils ca-certificates clang dbus-daemon file findutils gcc git jq libicu tar xz zlib-devel zstd \
    && dnf clean all
ARG TARGETARCH
ARG MISE_VERSION=2026.11.10
RUN case "$TARGETARCH" in \
      amd64) arch=x64 sha=d281de4697f99dcb4192b74c5c2a023d0a6f36a8a04adc304b4b93693c65db61 ;; \
      arm64) arch=arm64 sha=3efbddd8b386f7b08f458bb7f6be5a098f235e4192a62ae9fca13c57ecff0a79 ;; \
      *) exit 1 ;; \
    esac \
    && curl -fLsS --retry 3 "https://github.com/jdx/mise/releases/download/v$MISE_VERSION/mise-v$MISE_VERSION-linux-$arch-musl.tar.gz" -o mise.tar.gz \
    && echo "$sha  mise.tar.gz" | sha256sum -c - \
    && tar -xzf mise.tar.gz -C /usr/local/bin --strip-components=2 mise/bin/mise \
    && rm mise.tar.gz \
    && mise --version

#!/usr/bin/env bash
set -euo pipefail

app=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$app/../.." && pwd)
cache=${PACKAGE_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/futo-backups-packaging}
image=futo-backups-packaging:ubuntu-24.04
mkdir -p "$cache"/{home,mise,mise-cache,nuget,tmp}

docker build -q -t "$image" - > /dev/null <<'EOF'
FROM ubuntu:24.04
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    appstream build-essential ca-certificates clang curl desktop-file-utils file git jq libglib2.0-dev-bin xz-utils \
    zlib1g-dev zstd \
  && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://mise.run | MISE_INSTALL_PATH=/usr/local/bin/mise MISE_INSTALL_MUSL=1 sh
EOF

case $(uname -m) in
  x86_64) arch=amd64 ;;
  aarch64) arch=arm64 ;;
  *) exit 1 ;;
esac
bash "$app/scripts/device-runtime.sh" "$arch"
user="$(id -u):$(id -g)"
probe=$(mktemp -d "$cache/tmp/owner.XXXXXX")
if [ "$user" != 0:0 ] && [ "$(docker run --rm -v "$probe:/probe" "$image" stat -c %u /probe)" = 0 ]; then
  user=0:0
fi
rmdir "$probe"

mounts=(-v "$repo:$repo" -v "$cache:/cache")
if common=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2> /dev/null) && [ "${common#"$repo"/}" = "$common" ]; then
  mounts+=(-v "$common:$common:ro")
fi

docker run --rm -t --user "$user" "${mounts[@]}" -w "$app" \
  -e DEVICE_RUNTIME_PREPARED=1 -e HOME=/cache/home -e TMPDIR=/cache/tmp -e NUGET_PACKAGES=/cache/nuget \
  -e MISE_DATA_DIR=/cache/mise -e MISE_CACHE_DIR=/cache/mise-cache -e MISE_YES=1 \
  -e MISE_TRUSTED_CONFIG_PATHS="$repo" \
  -e MISE_DISABLE_TOOLS=node,pnpm,wrangler,golangci-lint,gh,k3d,kubectl,helm,tilt,kubeconform,kustomize,flux2,uv \
  -e DOTNET_CLI_TELEMETRY_OPTOUT=1 -e DOTNET_NOLOGO=1 \
  "$image" mise run lin:package "$@"

#!/usr/bin/env bash
set -euo pipefail

app=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$app/../.." && pwd)
case $(uname -m) in
  x86_64) arch=amd64 rid=linux-x64 ;;
  aarch64) arch=arm64 rid=linux-arm64 ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac
if [ "${1:-$arch}" != "$arch" ]; then
  echo "the CLI and helper build natively for $arch on this machine" >&2
  exit 1
fi
version=${2:-$(jq -r '."."' "$repo/.release-please-manifest.json")}

work=$(mktemp -d)
trap 'chmod -R u+w "$work/home" && rm -rf "$work"' EXIT
mkdir -p "$work"/{src,home,tmp}
(
  cd "$repo"
  tar --exclude=bin --exclude=obj --exclude=build --exclude=target --exclude=mise.local.toml \
    -cf - .editorconfig .release-please-manifest.json LICENSE .mise/{config.toml,mise.lock,tasks} \
    packages/{desktop-core,linux-app,linux-helper,restic-proxy,standalone-app/Dockerfile} \
    packages/*/.mise/tasks packages/*/*/.mise/tasks packages/{macos-app,windows-app}/mise.toml
) | tar -xf - -C "$work/src"

image=$(docker build -q -t futo-backups-cli:almalinux-9 - < "$app/scripts/cli.Dockerfile")
docker run --rm -v "$work:/work" -w /work/src/packages/linux-app \
  -e HOME=/work/home -e TMPDIR=/work/tmp -e MISE_YES=1 -e MISE_TRUSTED_CONFIG_PATHS=/work/src \
  -e MISE_DISABLE_TOOLS=node,pnpm,wrangler,golangci-lint,gh,k3d,kubectl,helm,tilt,kubeconform,kustomize,flux2,uv,air,nfpm,rclone \
  -e DOTNET_CLI_TELEMETRY_OPTOUT=1 -e DOTNET_NOLOGO=1 \
  "$image" bash -euc '
    uid=$(stat -c %u /work)
    gid=$(stat -c %g /work)
    if [ "$uid" != 0 ]; then
      echo "builder:x:$uid:$gid::/work/home:/bin/bash" >> /etc/passwd
    fi
    exec setpriv --reuid="$uid" --regid="$gid" --clear-groups bash scripts/cli-build.sh "$@"
  ' bash "$arch" "$version" "$rid"

build=$work/src/packages/linux-app/build
docker run --rm --network none -i -v "$build/publish-cli/$rid:/cli:ro" "$image" \
  python3 - /cli/futo-backups-cli < "$app/scripts/cli-terminal-test.py"
bash "$app/scripts/cli-smoke.sh" "$build/publish-cli/$rid" "$build/publish-helper/$rid" "$version"
for dir in publish-cli symbols-cli publish-helper; do
  mkdir -p "$app/build/$dir"
  rm -rf "$app/build/$dir/$rid"
  cp -a "$build/$dir/$rid" "$app/build/$dir/"
done

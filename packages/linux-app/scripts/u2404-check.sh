#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
app=$(cd "$here/.." && pwd)
repo=$(cd "$app/../.." && pwd)

if [ "${1:-}" = --inside ]; then
  shift
  out=$1
  shift
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null
  apt-get install -y -qq --no-install-recommends clang zlib1g-dev libglib2.0-bin libglib2.0-dev-bin libadwaita-1-0 libgtk-4-1 \
    librsvg2-common sway grim dbus ca-certificates fonts-cantarell adwaita-icon-theme yaru-theme-icon humanity-icon-theme breeze-icon-theme \
    python3-gi gir1.2-atspi-2.0 at-spi2-core wtype wl-clipboard poppler-utils >/dev/null 2>&1
  dpkg-query -W libadwaita-1-0 libgtk-4-1 | tee "$out/versions.txt"
  dpkg-query -W -f '${Version}' libadwaita-1-0 | grep -q '^1\.5\.' || { echo "libadwaita is not 1.5" >&2; exit 1; }
  dpkg-query -W -f '${Version}' libgtk-4-1 | grep -q '^4\.14\.' || { echo "GTK is not 4.14" >&2; exit 1; }
  cd "$app"
  dotnet publish src/FutoBackups.Linux/FutoBackups.Linux.csproj -c Release -r linux-x64 -p:PublishAot=true -o /publish 2>&1 | tee "$out/publish.log" | { grep -E 'warning|error|->' || true; } || { echo "the publish failed" >&2; exit 1; }
  if grep -qE ': (error|warning) ' "$out/publish.log"; then
    echo "the publish had warnings or errors" >&2
    exit 1
  fi
  [ -x /publish/futo-backups ] || { echo "the publish has no futo-backups" >&2; exit 1; }
  status=0
  FUTO_BACKUPS_BIN=/publish/futo-backups SCRATCH=/scratch DEFAULT_ICONS=${DEFAULT_ICONS:-Yaru} "$here/screenshots.sh" "$out" "$@" || status=$?
  exit $status
fi

out=$(realpath -m "${1:?usage: u2404-check.sh <out-dir> <scenario-file>...}")
shift
for staged in "$repo/packages/desktop-core/build/helpers/x64/restic" "$repo/packages/desktop-core/build/helpers/x64/restic-proxy" "$app/build/notices/linux-x64/THIRD-PARTY-NOTICES.txt"; do
  if [ ! -e "$staged" ]; then
    echo "$staged is missing: run mise run lin:publish here first, the container has neither mise nor go" >&2
    exit 1
  fi
done
mkdir -p "$out"
dotnet=${DOTNET_ROOT:?set DOTNET_ROOT to the .NET SDK to mount}
packages=${NUGET_PACKAGES:?set NUGET_PACKAGES to the NuGet cache to mount}
scenario_dir=$(mktemp -d)
trap 'rm -rf "$scenario_dir"' EXIT
scenarios=()
for scenario in "$@"; do
  name=${#scenarios[@]}.txt
  cp -- "$scenario" "$scenario_dir/$name"
  scenarios+=("/scenarios/$name")
done
status=0
docker run --rm \
  -v "$repo:/source:ro" -v "$dotnet:$dotnet:ro" -v "$packages:$packages:ro" -v "$out:/out" -v "$scenario_dir:/scenarios:ro" \
  -e "DOTNET_ROOT=$dotnet" -e "PATH=$dotnet:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
  -e "NUGET_PACKAGES=$packages" -e DOTNET_CLI_TELEMETRY_OPTOUT=1 -e DOTNET_NOLOGO=1 -e DOTNET_CLI_HOME=/root -e HOME=/root \
  -e "REPO=$repo" -e "OWNER=$(id -u):$(id -g)" \
  ubuntu:24.04 bash -c '
    set -e
    mkdir -p "$REPO" /scratch
    tar -C /source --exclude=bin --exclude=obj --exclude=node_modules -cf - \
      packages/linux-app packages/desktop-core packages/restic-proxy packages/standalone-app/Dockerfile .mise/tasks LICENSE | tar -C "$REPO" -xpf -
    status=0
    "$REPO/packages/linux-app/scripts/u2404-check.sh" --inside /out "$@" || status=$?
    chown -R "$OWNER" /out
    exit $status
  ' u2404-check "${scenarios[@]}" || status=$?
exit $status

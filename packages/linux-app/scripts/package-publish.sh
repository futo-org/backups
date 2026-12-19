#!/usr/bin/env bash
set -euo pipefail

usage="usage: package-publish.sh [--cli] [amd64|arm64] [version]"
app=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$app/../.." && pwd)

project=FutoBackups.Linux
executable=futo-backups
suffix=
notices=THIRD-PARTY-NOTICES.txt
if [ "${1:-}" = --cli ]; then
  shift
  project=FutoBackups.Linux.Cli
  executable=futo-backups-cli
  suffix=-cli
  notices=$executable.$notices
fi

case $(uname -m) in
  x86_64) native=amd64 ;;
  aarch64) native=arm64 ;;
  *) native=$(uname -m) ;;
esac
arch=${1:-$native}
version=${2:-$(jq -r '."."' "$repo/.release-please-manifest.json")}

case $arch in
  amd64) rid=linux-x64 machine=x86_64 ;;
  arm64) rid=linux-arm64 machine=aarch64 ;;
  *)
    echo "$usage" >&2
    exit 2
    ;;
esac

if [ "$arch" != "$native" ]; then
  echo "Native AOT builds $arch only on an $machine machine; this one is $(uname -m)" >&2
  exit 1
fi

publish=$app/build/publish$suffix/$rid
symbols=$app/build/symbols$suffix/$rid
rm -rf "$publish" "$symbols"
mkdir -p "$symbols"

dotnet publish "$app/src/$project/$project.csproj" -c Release -r "$rid" -o "$publish" -nologo \
  -p:PublishAot=true -p:StripSymbols=true -p:Version="$version" -p:ContinuousIntegrationBuild=true

find "$publish" \( -name '*.dbg' -o -name '*.pdb' \) -exec mv -t "$symbols" {} +
for file in "$executable" Helpers/restic Helpers/restic-proxy "$notices" LICENSE.txt; do
  if [ ! -s "$publish/$file" ]; then
    echo "the publish has no $file" >&2
    exit 1
  fi
done
chmod 0755 "$publish/$executable" "$publish/Helpers/restic" "$publish/Helpers/restic-proxy"

if [ "$executable" = futo-backups-cli ]; then
  if ! bash "$app/scripts/check-binaries.sh" 2.34 "$publish/$executable" "$publish/Helpers/restic" "$publish/Helpers/restic-proxy"; then
    if [ "${REQUIRE_GLIBC_BASELINE:-0}" = 1 ]; then exit 1; fi
    echo "warning: run mise run lin:cli-compat for a glibc 2.34 build" >&2
  fi
fi

echo "published $executable $version for $arch into $publish"

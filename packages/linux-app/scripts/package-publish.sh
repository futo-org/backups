#!/usr/bin/env bash
set -euo pipefail

usage="usage: package-publish.sh [amd64|arm64] [version]"
app=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$app/../.." && pwd)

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

publish=$app/build/publish/$rid
symbols=$app/build/symbols/$rid
rm -rf "$publish" "$symbols"
mkdir -p "$symbols"

dotnet publish "$app/src/FutoBackups.Linux/FutoBackups.Linux.csproj" -c Release -r "$rid" -o "$publish" -nologo \
  -p:PublishAot=true -p:StripSymbols=true -p:Version="$version" -p:ContinuousIntegrationBuild=true

find "$publish" \( -name '*.dbg' -o -name '*.pdb' \) -exec mv -t "$symbols" {} +
for file in futo-backups Helpers/restic Helpers/restic-proxy THIRD-PARTY-NOTICES.txt LICENSE.txt; do
  if [ ! -s "$publish/$file" ]; then
    echo "the publish has no $file" >&2
    exit 1
  fi
done
chmod 0755 "$publish/futo-backups" "$publish/Helpers/restic" "$publish/Helpers/restic-proxy"

echo "published FUTO Backups $version for $arch into $publish"

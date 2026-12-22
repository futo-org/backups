#!/usr/bin/env bash
set -euo pipefail

usage="usage: package.sh [amd64|arm64] [version]"
case $(uname -m) in
  x86_64) native=amd64 ;;
  aarch64) native=arm64 ;;
  *) native=$(uname -m) ;;
esac
arch=${1-$native}
app=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$app/../.." && pwd)
version=${2:-$(jq -r '."."' "$repo/.release-please-manifest.json")}
out=${PACKAGE_OUTPUT:-$app/build/packages}

case $arch in
  amd64) rid=linux-x64 rpm_arch=x86_64 pacman_arch=x86_64 ;;
  arm64) rid=linux-arm64 rpm_arch=aarch64 pacman_arch=aarch64 ;;
  *)
    echo "$usage" >&2
    exit 2
    ;;
esac

devices=$app/build/device-runtime/$arch
if [[ "${DEVICE_RUNTIME_PREPARED:-0}" != 1 ]]; then bash "$app/scripts/device-runtime.sh" "$arch"; fi
test -x "$devices/runtime/device-stream"
cli=$app/build/publish-cli/$rid
if [ "${REQUIRE_GLIBC_BASELINE:-0}" = 1 ]; then
  export PACKAGE_HELPER_BINARY=$app/build/publish-helper/$rid/futo-backups-helper
  bash "$app/scripts/check-binaries.sh" 2.34 "$cli/futo-backups-cli" "$cli/Helpers/restic" "$cli/Helpers/restic-proxy" "$PACKAGE_HELPER_BINARY"
fi

bash "$app/scripts/package-publish.sh" "$arch" "$version"

if [ "${REQUIRE_GLIBC_BASELINE:-0}" != 1 ]; then
  bash "$app/scripts/package-publish.sh" --cli "$arch" "$version"
fi
if [ "$("$cli/futo-backups-cli" version)" != "$version" ]; then
  echo "$cli does not contain futo-backups-cli $version" >&2
  exit 1
fi

data=$app/data
packaging=$app/packaging
stage=$app/build/stage/$arch
share=$stage/share
rm -rf "$stage"
mkdir -p "$share"/{applications,metainfo,icons,dbus-1/services} "$stage/doc" "$stage/repository" "$out"
out=$(cd "$out" && pwd)
cp -a "$app/build/publish/$rid" "$stage/lib"
rm -rf "$stage/lib/Helpers" "$stage/lib/LICENSE.txt"
mkdir -p "$stage/cli/Helpers"
install -m 0755 "$cli/futo-backups-cli" "$stage/cli/"
install -m 0755 "$cli/Helpers/restic" "$cli/Helpers/restic-proxy" "$stage/cli/Helpers/"
install -m 0644 "$cli/LICENSE.txt" "$cli/futo-backups-cli.THIRD-PARTY-NOTICES.txt" "$stage/"
cp -a "$devices/." "$stage/cli/Helpers/"
cp "$data/futo-backups.service" "$data/futo-backups-devices.service" "$stage/"
cp "$repo/LICENSE" "$stage/doc/copyright"
cp "$data/org.futo.Backups.desktop" "$share/applications/"
cp "$data/org.futo.Backups.service" "$share/dbus-1/services/"
cp -a "$data/icons/hicolor" "$share/icons/"
date=$(date -u -d "@${SOURCE_DATE_EPOCH:-$(date +%s)}" +%F)
metainfo=$share/metainfo/org.futo.Backups.metainfo.xml
sed "s#<releases/>#<releases>\n    <release version=\"$version\" date=\"$date\"/>\n  </releases>#" "$data/org.futo.Backups.metainfo.xml" > "$metainfo"
if ! grep -qF "<release version=\"$version\" date=\"$date\"/>" "$metainfo"; then
  echo "data/org.futo.Backups.metainfo.xml has no <releases/> for the release to go in" >&2
  exit 1
fi
if ! grep -qx 'Exec=/usr/bin/futo-backups --gapplication-service' "$share/dbus-1/services/org.futo.Backups.service"; then
  echo "data/org.futo.Backups.service does not start /usr/bin/futo-backups, which the packages install" >&2
  exit 1
fi
cp "$packaging/repository/futo-backups.sources" "$packaging/repository/futo-backups.repo" "$stage/repository/"
if [ -s "$packaging/repository/futo-backups.asc" ]; then
  cp "$packaging/repository/futo-backups.asc" "$stage/repository/"
else
  echo "warning: packaging/repository/futo-backups.asc is not committed, so the deb does not add the repository" >&2
  : > "$stage/repository/futo-backups.asc"
fi
cp -a "$packaging/deb" "$packaging/service" "$stage/"

if command -v desktop-file-validate > /dev/null; then
  desktop-file-validate "$share/applications/org.futo.Backups.desktop"
fi
if command -v appstreamcli > /dev/null; then
  appstreamcli validate --no-net --explain "$metainfo"
fi

nfpm_package() {
  local cli_dir=/usr/lib/futo-backups
  if [ "$1" = rpm ]; then cli_dir=/usr/libexec/futo-backups; fi
  (cd "$stage" && PACKAGE_ARCH=$arch PACKAGE_VERSION=$version CLI_DIR=$cli_dir nfpm package --config "$config" --packager "$1" --target "$out/$2")
}
for suffix in -cli ""; do
  config=nfpm$suffix.yaml
  sed "s/@VERSION@/$version/g" "$packaging/$config" > "$stage/$config"
  package=futo-backups$suffix
  nfpm_package deb "${package}_${version}_${arch}.deb"
  nfpm_package rpm "$package-$version.$rpm_arch.rpm"
  nfpm_package archlinux "$package-$version-1-$pacman_arch.pkg.tar.zst"
done

(cd "$repo" && mise run //packages/linux-helper:helper:package "$arch" "$version" "$out")

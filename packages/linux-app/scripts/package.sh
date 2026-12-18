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

if [ "${REQUIRE_GLIBC_BASELINE:-0}" = 1 ]; then
  export PACKAGE_HELPER_BINARY=$app/build/publish-helper/$rid/futo-backups-helper
  bash "$app/scripts/check-binaries.sh" 2.34 "$app/build/publish-cli/$rid/futo-backups-cli" "$PACKAGE_HELPER_BINARY"
fi

bash "$app/scripts/package-publish.sh" "$arch" "$version"

data=$app/data
packaging=$app/packaging
stage=$app/build/stage/$arch
share=$stage/share
rm -rf "$stage"
mkdir -p "$share"/{applications,metainfo,icons,dbus-1/services} "$stage/doc" "$stage/repository" "$out"
out=$(cd "$out" && pwd)
cp -a "$app/build/publish/$rid" "$stage/lib"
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
cp -a "$packaging/deb" "$stage/deb"

if command -v desktop-file-validate > /dev/null; then
  desktop-file-validate "$share/applications/org.futo.Backups.desktop"
fi
if command -v appstreamcli > /dev/null; then
  appstreamcli validate --no-net --explain "$metainfo"
fi

nfpm_package() {
  (cd "$stage" && PACKAGE_ARCH=$arch PACKAGE_VERSION=$version nfpm package --config "$packaging/nfpm.yaml" --packager "$1" --target "$out/$2")
}
nfpm_package deb "futo-backups_${version}_${arch}.deb"
nfpm_package rpm "futo-backups-${version}.${rpm_arch}.rpm"
nfpm_package archlinux "futo-backups-${version}-1-${pacman_arch}.pkg.tar.zst"

(cd "$repo" && mise run //packages/linux-helper:helper:package "$arch" "$version" "$out")

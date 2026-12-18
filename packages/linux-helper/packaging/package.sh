#!/usr/bin/env bash
set -euo pipefail

usage="usage: package.sh <amd64|arm64> [version] [output dir]"
arch=${1:?$usage}
helper=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$helper/../.." && pwd)
version=${2:-$(jq -r '."."' "$repo/.release-please-manifest.json")}
out=${3:-$helper/target/packages}

case $arch in
  amd64) machine=x86_64 rpm_arch=x86_64 pacman_arch=x86_64 ;;
  arm64) machine=aarch64 rpm_arch=aarch64 pacman_arch=aarch64 ;;
  *)
    echo "$usage" >&2
    exit 2
    ;;
esac

if [ "$(uname -m)" != "$machine" ]; then
  echo "the helper builds $arch only on an $machine machine; this one is $(uname -m)" >&2
  exit 1
fi

binary=${PACKAGE_HELPER_BINARY:-}
if [ -z "$binary" ]; then
  (cd "$helper" && FUTO_BACKUPS_HELPER_VERSION=$version cargo build --release --locked)
  binary=$helper/target/release/futo-backups-helper
fi
reported=$("$binary" --version)
if [ "$reported" != "futo-backups-helper $version" ]; then
  echo "the helper reports \"$reported\", not futo-backups-helper $version" >&2
  exit 1
fi

packaging=$helper/packaging
stage=$helper/target/package/$arch
rm -rf "$stage"
mkdir -p "$stage/doc" "$out"
out=$(cd "$out" && pwd)
install -m 0755 "$binary" "$stage/futo-backups-helper"
cp -a "$helper/data" "$stage/data"
cp -a "$packaging/scripts" "$stage/scripts"
cp "$repo/LICENSE" "$stage/doc/copyright"
bash "$packaging/notices.sh" > "$stage/futo-backups-helper.THIRD-PARTY-NOTICES.txt"

nfpm_package() {
  local packager=$1 filename=$2 helper_dir=$3 file
  for file in "$helper"/data/*.service; do
    sed "s#/usr/libexec/futo-backups/#$helper_dir/#g" "$file" > "$stage/data/${file##*/}"
  done
  (cd "$stage" && PACKAGE_ARCH=$arch PACKAGE_VERSION=$version HELPER_DIR=$helper_dir \
    nfpm package --config "$packaging/nfpm.yaml" --packager "$packager" --target "$out/$filename")
}
nfpm_package deb "futo-backups-helper_${version}_${arch}.deb" /usr/libexec/futo-backups
nfpm_package rpm "futo-backups-helper-${version}.${rpm_arch}.rpm" /usr/libexec/futo-backups
nfpm_package archlinux "futo-backups-helper-${version}-1-${pacman_arch}.pkg.tar.zst" /usr/lib/futo-backups

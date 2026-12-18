#!/usr/bin/env bash
set -euo pipefail

usage="usage: package-aur.sh <packages dir> <output dir> [version]"
packages=$(cd "${1:?$usage}" && pwd)
out=${2:?$usage}
app=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$app/../.." && pwd)
version=${3:-$(jq -r '."."' "$repo/.release-please-manifest.json")}

checksum() {
  local file=$packages/$1
  if [ ! -f "$file" ]; then
    echo "$packages has no $1; build both architectures first" >&2
    exit 1
  fi
  sha256sum "$file" | cut -d' ' -f1
}

for package in futo-backups-cli futo-backups futo-backups-helper; do
  template=$app/packaging/aur/$package-bin
  x86_64=$(checksum "$package-$version-1-x86_64.pkg.tar.zst")
  aarch64=$(checksum "$package-$version-1-aarch64.pkg.tar.zst")
  mkdir -p "$out/$package-bin"
  sed -e "s/@VERSION@/$version/" -e "s/@SHA256_X86_64@/$x86_64/" -e "s/@SHA256_AARCH64@/$aarch64/" \
    "$template/PKGBUILD.in" > "$out/$package-bin/PKGBUILD"
  find "$template" -name '*.install' -exec cp {} "$out/$package-bin/" \;
done

grep -qxF 'provides=("futo-backups=$pkgver-$pkgrel")' "$out/futo-backups-bin/PKGBUILD" ||
  { echo "the AUR app must provide its version of futo-backups" >&2; exit 1; }
grep -qxF 'provides=("futo-backups-cli=$pkgver-$pkgrel")' "$out/futo-backups-cli-bin/PKGBUILD" ||
  { echo "the AUR CLI must provide its version of futo-backups-cli" >&2; exit 1; }
grep -qxF 'depends=("futo-backups-cli>=$pkgver" polkit dbus)' "$out/futo-backups-helper-bin/PKGBUILD" ||
  { echo "the AUR helper must require at least its version of futo-backups-cli" >&2; exit 1; }

echo "wrote the AUR PKGBUILDs for $version into $out"

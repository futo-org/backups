#!/usr/bin/env bash
set -euo pipefail

usage="usage: package-repository.sh [--republish] <packages dir> <repository dir>"
republish=false
if [ "${1:-}" = --republish ]; then
  republish=true
  shift
fi
packages=$(cd "${1:?$usage}" && pwd -P)
repository=$(realpath -m "${2:?$usage}")
app=$(cd "$(dirname "$0")/.." && pwd -P)
marker=.futo-backups-repository

case "$packages/" in
  "${repository%/}"/*)
    echo "$repository holds $packages, and building the repositories replaces it; pick another repository dir" >&2
    exit 2
    ;;
esac
case "$app/" in
  "${repository%/}"/*)
    echo "$repository holds $app, whose packaging files building the repositories reads; pick another repository dir" >&2
    exit 2
    ;;
esac
if [ -L "${2%/}" ]; then
  echo "$2 is a symlink; pass the directory itself" >&2
  exit 2
fi
check_destination() {
  if [ -e "$repository" ] && { [ ! -d "$repository" ] || { [ -n "$(ls -A "$repository")" ] && [ ! -e "$repository/$marker" ]; }; }; then
    echo "$repository is not empty and was not built by package-repository.sh; pick another repository dir" >&2
    exit 2
  fi
}
check_destination

if [ -z "${LINUX_PACKAGES_SIGNING_KEY:-}" ]; then
  echo "LINUX_PACKAGES_SIGNING_KEY must hold the armored OpenPGP secret key that signs the repositories" >&2
  exit 1
fi

shopt -s nullglob
debs=("$packages"/*.deb)
rpms=("$packages"/*.rpm)
if [ "${#debs[@]}" -eq 0 ] || [ "${#rpms[@]}" -eq 0 ]; then
  echo "$packages holds no deb or no rpm packages" >&2
  exit 1
fi

mirrorlist_url=$(sed -n 's/^mirrorlist=//p' "$app/packaging/repository/futo-backups.repo")
if [ "${mirrorlist_url%/mirrorlist}" = "$mirrorlist_url" ]; then
  echo "packaging/repository/futo-backups.repo has no mirrorlist=<rpm repository URL>/mirrorlist" >&2
  exit 1
fi

mkdir -p "$(dirname "$repository")"
staging=$(mktemp -d "$(dirname "$repository")/.repository.XXXXXX")
chmod 0755 "$staging"
GNUPGHOME=$(mktemp -d)
export GNUPGHOME
trap 'gpgconf --kill all > /dev/null 2>&1 || true; rm -rf "$GNUPGHOME" "$staging"' EXIT
printf '%s\n' "$LINUX_PACKAGES_SIGNING_KEY" | gpg --batch --quiet --import
fingerprint=$(gpg --batch --with-colons --list-secret-keys | awk -F: '$1 == "fpr" { print $10; exit }')
if [ -z "$fingerprint" ]; then
  echo "LINUX_PACKAGES_SIGNING_KEY holds no secret key" >&2
  exit 1
fi

primary_fingerprints() {
  gpg --batch --with-colons --import-options show-only --import "$1" |
    awk -F: '$1 == "pub" { primary = 1; next } $1 == "fpr" && primary { print $10; primary = 0 }'
}

public_key=$GNUPGHOME/futo-backups.asc
gpg --batch --armor --export "$fingerprint" > "$public_key"
committed=$app/packaging/repository/futo-backups.asc
if [ -s "$committed" ] && [ "$(primary_fingerprints "$committed")" != "$fingerprint" ]; then
  echo "packaging/repository/futo-backups.asc must hold only the public key of LINUX_PACKAGES_SIGNING_KEY ($fingerprint); it holds $(primary_fingerprints "$committed" | paste -sd ' ')" >&2
  exit 1
fi

published_key=$public_key
published_name="the public key of LINUX_PACKAGES_SIGNING_KEY"
if [ -s "$committed" ]; then
  published_key=$committed
  published_name="packaging/repository/futo-backups.asc, the key the deb installs"
fi
keyring=$GNUPGHOME/published.gpg
gpg --batch --dearmor < "$published_key" > "$keyring"

sign() {
  gpg --batch --yes --local-user "$fingerprint" --digest-algo SHA512 "$@"
}

check_signature() {
  local signed=$1
  shift
  if ! gpgv --keyring "$keyring" "$@" > /dev/null 2>&1; then
    echo "$signed does not verify with $published_name; commit the current public key, and get any new signing subkey to existing clients before signing with it" >&2
    exit 1
  fi
}

probe=$GNUPGHOME/probe
printf 'probe\n' > "$probe"
sign --armor --detach-sign --output "$probe.asc" "$probe"
check_signature "A signature by LINUX_PACKAGES_SIGNING_KEY" "$probe.asc" "$probe"

sums=$packages/SHA256SUMS
if [ "$republish" = true ]; then
  if [ ! -s "$sums" ] || [ ! -s "$sums.asc" ]; then
    echo "$packages has no signed SHA256SUMS, so these packages were not published with this key" >&2
    exit 1
  fi
  if ! status=$(gpg --batch --status-fd 1 --verify "$sums.asc" "$sums" 2> /dev/null) ||
    ! awk -v primary="$fingerprint" '$1 == "[GNUPG:]" && $2 == "VALIDSIG" && $NF == primary { found = 1 } END { exit !found }' <<< "$status"; then
    echo "SHA256SUMS.asc is not a signature of SHA256SUMS by $fingerprint" >&2
    exit 1
  fi
  (cd "$packages" && sha256sum --check --strict --quiet SHA256SUMS)
  for file in "${debs[@]}" "${rpms[@]}"; do
    if ! awk -v name="$(basename "$file")" '$2 == name || $2 == "*" name { found = 1 } END { exit !found }' "$sums"; then
      echo "$(basename "$file") is not listed in SHA256SUMS" >&2
      exit 1
    fi
  done
else
  rpmsign --addsign \
    --define "__gpg $(command -v gpg)" --define "_gpg_name $fingerprint" \
    --define "_gpg_digest_algo sha512" --define "_gpg_path $GNUPGHOME" \
    "${rpms[@]}" > /dev/null
fi

rpmdb=$GNUPGHOME/rpmdb
mkdir -p "$rpmdb"
rpmkeys --dbpath "$rpmdb" --import "$published_key"
for rpm in "${rpms[@]}"; do
  if ! rpmkeys --dbpath "$rpmdb" --checksig "$rpm" | grep -q ': digests signatures OK$'; then
    echo "$(basename "$rpm") is not signed with $fingerprint" >&2
    exit 1
  fi
done

if [ "$republish" = false ]; then
  (cd "$packages" && sha256sum -- *.deb *.rpm *.pkg.tar.zst > SHA256SUMS)
  sign --armor --detach-sign --output "$sums.asc" "$sums"
fi

mkdir -p "$staging/rpm"
cp "$published_key" "$staging/futo-backups.asc"
cp "${rpms[@]}" "$staging/rpm/"
createrepo_c --quiet --checksum sha512 "$staging/rpm"
sign --armor --detach-sign --output "$staging/rpm/repodata/repomd.xml.asc" "$staging/rpm/repodata/repomd.xml"
next=$GNUPGHOME/generation
mkdir -p "$next"
createrepo_c --quiet --checksum sha512 --location-prefix ../../ --outputdir "$next" "$staging/rpm"
sign --armor --detach-sign --output "$next/repodata/repomd.xml.asc" "$next/repodata/repomd.xml"
generation=$(cat "$next/repodata/repomd.xml" "$next/repodata/repomd.xml.asc" | sha256sum | cut -d' ' -f1)
mkdir -p "$staging/rpm/g/$generation"
mv "$next/repodata" "$staging/rpm/g/$generation/repodata"
printf '%s/g/%s/\n' "${mirrorlist_url%/mirrorlist}" "$generation" > "$staging/rpm/mirrorlist"
cp "$app/packaging/repository/futo-backups.repo" "$staging/rpm/futo-backups.repo"

apt=$staging/apt
mkdir -p "$apt/pool/main" "$apt/dists/stable/main"
cp "${debs[@]}" "$apt/pool/main/"
architectures=$(for deb in "$apt"/pool/main/*.deb; do dpkg-deb --field "$deb" Architecture; done | sort -u | tr '\n' ' ')
for arch in $architectures; do
  binary=$apt/dists/stable/main/binary-$arch
  mkdir -p "$binary"
  (cd "$apt" && apt-ftparchive -o APT::FTPArchive::MD5=false -o APT::FTPArchive::SHA1=false --arch "$arch" packages pool/main) > "$binary/Packages"
  gzip -9nk "$binary/Packages"
  xz -9k "$binary/Packages"
done
(cd "$apt/dists/stable" && apt-ftparchive \
  -o APT::FTPArchive::MD5=false -o APT::FTPArchive::SHA1=false \
  -o APT::FTPArchive::Release::Acquire-By-Hash=yes \
  -o APT::FTPArchive::Release::Origin=FUTO \
  -o APT::FTPArchive::Release::Label="FUTO Backups" \
  -o APT::FTPArchive::Release::Suite=stable \
  -o APT::FTPArchive::Release::Codename=stable \
  -o APT::FTPArchive::Release::Architectures="${architectures% }" \
  -o APT::FTPArchive::Release::Components=main \
  -o APT::FTPArchive::Release::Description="FUTO Backups packages" \
  release .) > "$apt/Release.tmp"
mv "$apt/Release.tmp" "$apt/dists/stable/Release"
for index in "$apt"/dists/stable/main/binary-*/Packages*; do
  by_hash=$(dirname "$index")/by-hash
  mkdir -p "$by_hash/SHA256" "$by_hash/SHA512"
  cp "$index" "$by_hash/SHA256/$(sha256sum "$index" | cut -d' ' -f1)"
  cp "$index" "$by_hash/SHA512/$(sha512sum "$index" | cut -d' ' -f1)"
done
sign --clearsign --output "$apt/dists/stable/InRelease" "$apt/dists/stable/Release"
sign --armor --detach-sign --output "$apt/dists/stable/Release.gpg" "$apt/dists/stable/Release"
cp "$app/packaging/repository/futo-backups.sources" "$apt/futo-backups.sources"

check_signature apt/dists/stable/InRelease "$apt/dists/stable/InRelease"
check_signature apt/dists/stable/Release.gpg "$apt/dists/stable/Release.gpg" "$apt/dists/stable/Release"
for repomd in "$staging"/rpm/repodata/repomd.xml "$staging"/rpm/g/*/repodata/repomd.xml; do
  check_signature "${repomd#"$staging"/}.asc" "$repomd.asc" "$repomd"
done

if grep -qE '^(MD5Sum|SHA1):' "$apt/dists/stable/Release"; then
  echo "the apt Release file lists MD5 or SHA-1 sums" >&2
  exit 1
fi

touch "$staging/$marker"
check_destination
rm -rf "$repository"
mv -T "$staging" "$repository"
echo "signed the apt and rpm repositories with $fingerprint into $repository"

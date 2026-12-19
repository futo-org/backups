#!/usr/bin/env bash
set -euo pipefail

usage="usage: package-upload.sh <repository dir>"
repository=$(cd "${1:?$usage}" && pwd)

if [ -n "${PACKAGE_UPLOAD_REMOTE:-}" ]; then
  remote=$PACKAGE_UPLOAD_REMOTE
else
  for name in LINUX_PACKAGES_R2_ACCESS_KEY_ID LINUX_PACKAGES_R2_SECRET_ACCESS_KEY LINUX_PACKAGES_R2_BUCKET CLOUDFLARE_ACCOUNT_ID; do
    if [ -z "${!name:-}" ]; then
      echo "$name is not set" >&2
      exit 1
    fi
  done
  export RCLONE_CONFIG_R2_TYPE=s3
  export RCLONE_CONFIG_R2_PROVIDER=Cloudflare
  export RCLONE_CONFIG_R2_ACCESS_KEY_ID=$LINUX_PACKAGES_R2_ACCESS_KEY_ID
  export RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=$LINUX_PACKAGES_R2_SECRET_ACCESS_KEY
  export RCLONE_CONFIG_R2_ENDPOINT=https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com
  export RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
  remote=r2:$LINUX_PACKAGES_R2_BUCKET
fi

for required in futo-backups.asc apt/dists/stable/InRelease apt/dists/stable/Release.gpg rpm/repodata/repomd.xml \
  rpm/repodata/repomd.xml.asc rpm/mirrorlist; do
  if [ ! -s "$repository/$required" ]; then
    echo "$repository has no $required; build it with package-repository.sh" >&2
    exit 1
  fi
done
generation=$(sed -n 's#^.*/rpm/g/\([0-9a-f]\{64\}\)/$#\1#p' "$repository/rpm/mirrorlist")
if [ -z "$generation" ] || [ ! -s "$repository/rpm/g/$generation/repodata/repomd.xml" ] ||
  [ ! -s "$repository/rpm/g/$generation/repodata/repomd.xml.asc" ]; then
  echo "$repository/rpm/mirrorlist does not name a signed generation in rpm/g; build it with package-repository.sh" >&2
  exit 1
fi

immutable=(--immutable --header-upload "Cache-Control: public, max-age=31536000, immutable")
fresh=(--header-upload "Cache-Control: no-cache")

fixed_repomd_matches() {
  local file
  for file in repomd.xml repomd.xml.asc; do
    rclone cat "$remote/rpm/repodata/$file" | cmp -s - "$repository/rpm/repodata/$file" || return 1
  done
}

upload_fixed_repomd() {
  local attempt
  for attempt in 1 2 3; do
    if rclone copy --checksum "${fresh[@]}" --include '/repomd.xml*' "$repository/rpm/repodata" "$remote/rpm/repodata" &&
      fixed_repomd_matches; then
      return 0
    fi
    echo "rpm/repodata/repomd.xml and repomd.xml.asc did not upload as a pair (attempt $attempt)" >&2
  done
  return 1
}

rclone copy --checksum "${immutable[@]}" "$repository/apt/pool" "$remote/apt/pool"
rclone copy --checksum "${immutable[@]}" --include '/*.rpm' "$repository/rpm" "$remote/rpm"
rclone copy --checksum "${immutable[@]}" "$repository/rpm/g" "$remote/rpm/g"
rclone copy --checksum "${immutable[@]}" --exclude '/repomd.xml*' "$repository/rpm/repodata" "$remote/rpm/repodata"
rclone copy --checksum "${immutable[@]}" --include '/main/binary-*/by-hash/**' "$repository/apt/dists/stable" "$remote/apt/dists/stable"
rclone copy --checksum "${fresh[@]}" --include '/main/binary-*/Packages*' "$repository/apt/dists/stable" "$remote/apt/dists/stable"
rclone copy --checksum "${fresh[@]}" --include '/Release' --include '/Release.gpg' "$repository/apt/dists/stable" "$remote/apt/dists/stable"
rclone copy --checksum "${fresh[@]}" --include '/InRelease' "$repository/apt/dists/stable" "$remote/apt/dists/stable"
upload_fixed_repomd
rclone copy --checksum "${fresh[@]}" --include '/mirrorlist' "$repository/rpm" "$remote/rpm"
rclone copy --checksum "${fresh[@]}" --include '/futo-backups.asc' "$repository" "$remote"
rclone copy --checksum "${fresh[@]}" --include '/futo-backups.sources' "$repository/apt" "$remote/apt"
rclone copy --checksum "${fresh[@]}" --include '/futo-backups.repo' "$repository/rpm" "$remote/rpm"

echo "uploaded the repositories to $remote"

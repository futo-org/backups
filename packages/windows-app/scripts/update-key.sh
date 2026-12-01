#!/usr/bin/env bash
set -euo pipefail

private=${1:?usage: update-key.sh <where to write the private key>}
package=$(cd "$(dirname "$0")/.." && pwd)
public="$package/packaging/update-public-key.pem"
# Installed apps trust only the existing public key, so replacing it strands them.
for existing in "$private" "$public"; do
  if [ -e "$existing" ]; then
    echo "$existing already exists; refusing to replace the update signing key" >&2
    exit 1
  fi
done
mkdir -p "$package/packaging"
umask 077
openssl ecparam -name prime256v1 -genkey -noout -out "$private"
openssl ec -in "$private" -pubout -out "$public"
echo "Wrote $package/packaging/update-public-key.pem. Store $private as WINDOWS_UPDATE_PRIVATE_KEY in the windows-release environment, then delete it."

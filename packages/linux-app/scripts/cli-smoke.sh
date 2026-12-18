#!/usr/bin/env bash
set -euo pipefail

usage="usage: cli-smoke.sh <cli dir> <helper dir> <version>"
cli=$(cd "${1:?$usage}" && pwd)
helper=$(cd "${2:?$usage}" && pwd)
version=${3:?$usage}

for image in \
  debian:12@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75 \
  ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f \
  almalinux:9@sha256:02df05719ef287ebd0df0a1eedb9172a00bd70703aed7b25660e426b8e0d6047
do
  echo "Checking the CLI and helper on $image"
  docker run --rm --network none -v "$cli:/cli:ro" -v "$helper:/helper:ro" "$image" bash -euo pipefail -c '
    libraries=$(ldconfig -p)
    if grep -E "lib(gtk|adwaita|icu)" <<< "$libraries"; then
      echo "expected a headless image without GTK and ICU" >&2
      exit 1
    fi
    env -i /cli/futo-backups-cli version | grep -Fx -- "$1"
    env -i /helper/futo-backups-helper --version | grep -Fx "futo-backups-helper $1"
    env -i /cli/Helpers/restic version
    status=0
    env -i /cli/futo-backups-cli status --json || status=$?
    test "$status" = 3
  ' bash "$version"
done

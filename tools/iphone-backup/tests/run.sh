#!/bin/bash
set -euo pipefail
base=$(cd "$(dirname "$0")/.." && pwd -P)
cli=$(realpath "${1:?Pass the published futo-backups-cli executable}")
test -x "$cli"
test -x "$(dirname "$cli")/Helpers/restic"
test -x "$(dirname "$cli")/Helpers/restic-proxy"
tmp=$(mktemp -d)
work="$tmp/samples"
mkdir -m 755 "$work"
trap 'rm -rf "$tmp"' EXIT
if [[ $# == 3 ]]; then
    mkdir -m 700 "$3"
    for revision in one two; do
        mkdir "$work/$revision"
        for file in notes.sqlite track.bin; do
            install -m 644 "$2/$revision/$file" "$work/$revision/$file"
        done
    done
    chmod 755 "$work" "$work"/{one,two}
elif [[ $# != 1 ]]; then
    exit 2
fi
docker run --rm --network none --user 0:0 --read-only --cap-drop=ALL --security-opt=no-new-privileges \
    --mount "type=bind,src=$(dirname "$cli"),dst=/app,readonly" \
    --mount "type=bind,src=$base,dst=/probe,readonly" \
    --mount "type=bind,src=$work,dst=/samples,readonly" \
    --tmpfs /tmp:rw,nosuid,nodev --tmpfs /root:rw,nosuid,nodev \
    --tmpfs /run:rw,nosuid,nodev --tmpfs /var/lib/futo-backups:rw,nosuid,nodev \
    --tmpfs /var/cache/futo-backups:rw,nosuid,nodev \
    -e FUTO_BACKUPS_SERVER_SELECTION=1 -e LANG=C.UTF-8 -e PATH=/app:/usr/bin:/bin \
    --entrypoint python3 "${IMAGE:-futo-backups-packaging:ubuntu-24.04}" -B /probe/tests/integration.py > "$work.tar"
if [[ $# == 3 ]]; then
    tar -xf "$work.tar" -C "$3" notes.sqlite track.bin
fi

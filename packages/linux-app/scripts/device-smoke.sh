#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
dir=$(realpath "${1:?specify the built packages directory}")
docker run --rm --network none -v "$dir:/packages:ro" -v "$here/device-smoke.py:/check.py:ro" \
  -v "$here/device-shutdown.py:/shutdown.py:ro" python:3.13-slim-trixie bash -euc '
    dpkg-deb -x /packages/futo-backups-cli_*.deb /
    printf "%s\n" "#!/bin/sh" "exec python3 -B /check.py systemctl \"\$@\"" > /usr/bin/systemctl
    chmod 0755 /usr/bin/systemctl
    setpriv --reuid=nobody --regid=nogroup --clear-groups python3 -B /check.py
    export DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1
    setpriv --reuid=nobody --regid=nogroup --clear-groups python3 -B /check.py upgrade &
    check=$!
    for attempt in {1..150}; do
      if test -f /tmp/cli-ready; then break; fi
      kill -0 "$check"
      sleep 0.1
    done
    test -f /tmp/cli-ready
    dpkg-deb -x /packages/futo-backups_*.deb /
    touch /tmp/desktop-installed
    wait "$check"
    rm /usr/bin/futo-backups-devices
    printf "%s\n" "#!/bin/sh" "exec python3 -B /shutdown.py \"\$@\"" > /usr/bin/futo-backups-devices
    chmod 0755 /usr/bin/futo-backups-devices
    setpriv --reuid=nobody --regid=nogroup --clear-groups python3 -B /shutdown.py
  '

#!/usr/bin/env bash
set -euo pipefail

package=$(cd "$(dirname "$0")/.." && pwd)

if [ -z "${S3_COMPAT_TARGETS+set}" ]; then
  port=19114
  data=$(mktemp -d)
  mkdir -p "$data/root" "$data/sidecar"
  native() { cygpath -w "$1" 2>/dev/null || echo "$1"; }
  versitygw --access compat --secret compat-secret-key --port "127.0.0.1:$port" \
    posix --sidecar "$(native "$data/sidecar")" "$(native "$data/root")" >"$data/versitygw.log" 2>&1 &
  gateway=$!
  trap 'kill "$gateway" 2>/dev/null || true; wait "$gateway" 2>/dev/null || true; rm -rf "$data"' EXIT

  for _ in $(seq 1 60); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/")" != 000 ] && break
    if ! kill -0 "$gateway" 2>/dev/null; then
      cat "$data/versitygw.log" >&2
      exit 1
    fi
    sleep 1
  done

  export S3_COMPAT_TARGETS="[{\"name\":\"VersityGW\",\"endpoint\":\"http://127.0.0.1:$port\",\"accessKeyId\":\"compat\",\"secretAccessKey\":\"compat-secret-key\"}]"
fi

dotnet test --project "$package/tests/FutoBackups.Core.Tests" --filter-class FutoBackups.Core.Tests.S3.S3CompatibilityTests "$@"

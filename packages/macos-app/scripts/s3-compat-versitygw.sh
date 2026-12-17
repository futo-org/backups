#!/usr/bin/env bash
set -euo pipefail

port=${VERSITYGW_PORT:-19204}
data=$(mktemp -d)
log="$data.log"
versitygw --access compat --secret compat-secret-key --port "127.0.0.1:$port" posix "$data" >"$log" 2>&1 &
gateway=$!
trap 'kill "$gateway" 2>/dev/null || true; wait "$gateway" 2>/dev/null || true; rm -rf "$data" "$log"' EXIT

for _ in $(seq 1 60); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/")" != 000 ] && break
  if ! kill -0 "$gateway" 2>/dev/null; then
    cat "$log" >&2
    exit 1
  fi
  sleep 1
done

S3_COMPAT_TARGETS="[{\"name\":\"VersityGW\",\"endpoint\":\"http://127.0.0.1:$port\",\"accessKeyId\":\"compat\",\"secretAccessKey\":\"compat-secret-key\"}]"
export S3_COMPAT_TARGETS
mise run mac:test:s3-compat

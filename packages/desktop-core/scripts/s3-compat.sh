#!/usr/bin/env bash
set -euo pipefail

package=$(cd "$(dirname "$0")/.." && pwd)

if [ -z "${S3_COMPAT_TARGETS+set}" ]; then
  port=19114
  tls_port=19115
  rustfs_port=19116
  data=$(mktemp -d)
  mkdir -p "$data/root" "$data/sidecar" "$data/tls-root" "$data/tls-sidecar" "$data/rustfs"
  native() { cygpath -w "$1" 2>/dev/null || echo "$1"; }
  servers=()
  trap 'for server in "${servers[@]}"; do kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; done; rm -rf "$data"' EXIT

  MSYS2_ARG_CONV_EXCL="/CN=" openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=127.0.0.1" \
    -addext "subjectAltName=IP:127.0.0.1,DNS:localhost" \
    -keyout "$data/tls.key" -out "$data/tls.crt" >"$data/openssl.log" 2>&1 || { cat "$data/openssl.log" >&2; exit 1; }

  versitygw --access compat --secret compat-secret-key --port "127.0.0.1:$port" \
    posix --sidecar "$(native "$data/sidecar")" "$(native "$data/root")" >"$data/versitygw.log" 2>&1 &
  servers+=($!)
  versitygw --access compat --secret compat-secret-key --port "127.0.0.1:$tls_port" \
    --cert "$(native "$data/tls.crt")" --key "$(native "$data/tls.key")" \
    posix --sidecar "$(native "$data/tls-sidecar")" "$(native "$data/tls-root")" >"$data/versitygw-tls.log" 2>&1 &
  servers+=($!)
  RUSTFS_CONSOLE_ENABLE=false rustfs server --address "127.0.0.1:$rustfs_port" \
    --access-key compat --secret-key compat-secret-key "$(native "$data/rustfs")" >"$data/rustfs.log" 2>&1 &
  servers+=($!)

  wait_for() {
    local url=$1 server=$2 log=$3
    for _ in $(seq 1 60); do
      [ "$(curl -sk -o /dev/null -w '%{http_code}' "$url")" != 000 ] && return
      if ! kill -0 "$server" 2>/dev/null; then
        cat "$log" >&2
        exit 1
      fi
      sleep 1
    done
    echo "$url did not answer" >&2
    exit 1
  }
  wait_for "http://127.0.0.1:$port/" "${servers[0]}" "$data/versitygw.log"
  wait_for "https://127.0.0.1:$tls_port/" "${servers[1]}" "$data/versitygw-tls.log"
  wait_for "http://127.0.0.1:$rustfs_port/" "${servers[2]}" "$data/rustfs.log"

  export S3_COMPAT_TARGETS="[
    {\"name\":\"VersityGW\",\"endpoint\":\"http://127.0.0.1:$port\",\"accessKeyId\":\"compat\",\"secretAccessKey\":\"compat-secret-key\"},
    {\"name\":\"VersityGW TLS\",\"endpoint\":\"https://127.0.0.1:$tls_port\",\"accessKeyId\":\"compat\",\"secretAccessKey\":\"compat-secret-key\",\"insecureTls\":true},
    {\"name\":\"RustFS\",\"endpoint\":\"http://127.0.0.1:$rustfs_port\",\"accessKeyId\":\"compat\",\"secretAccessKey\":\"compat-secret-key\"}
  ]"
fi

dotnet test --project "$package/tests/FutoBackups.Core.Tests" --filter-class FutoBackups.Core.Tests.S3.S3CompatibilityTests "$@"

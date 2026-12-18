#!/usr/bin/env bash
set -euo pipefail

port=${VERSITYGW_PORT:-19204}
tls_port=${VERSITYGW_TLS_PORT:-19205}
work=$(mktemp -d)
mkdir -p "$work/plain" "$work/tls"
gateways=()
trap 'for pid in "${gateways[@]}"; do kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; done; rm -rf "$work"' EXIT

openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=127.0.0.1" \
  -addext "subjectAltName=IP:127.0.0.1,DNS:localhost" \
  -keyout "$work/key.pem" -out "$work/cert.pem" >/dev/null 2>&1

versitygw --access compat --secret compat-secret-key --port "127.0.0.1:$port" \
  posix "$work/plain" >"$work/plain.log" 2>&1 &
gateways+=($!)
versitygw --access compat --secret compat-secret-key --port "127.0.0.1:$tls_port" \
  --cert "$work/cert.pem" --key "$work/key.pem" posix "$work/tls" >"$work/tls.log" 2>&1 &
gateways+=($!)

wait_for() {
  local url=$1 pid=$2 log=$3
  for _ in $(seq 1 60); do
    [ "$(curl -sk -o /dev/null -w '%{http_code}' "$url")" != 000 ] && return 0
    if ! kill -0 "$pid" 2>/dev/null; then
      cat "$log" >&2
      exit 1
    fi
    sleep 1
  done
  cat "$log" >&2
  exit 1
}

wait_for "http://127.0.0.1:$port/" "${gateways[0]}" "$work/plain.log"
wait_for "https://127.0.0.1:$tls_port/" "${gateways[1]}" "$work/tls.log"

credentials='"accessKeyId":"compat","secretAccessKey":"compat-secret-key"'
S3_COMPAT_TARGETS="[{\"name\":\"VersityGW\",\"endpoint\":\"http://127.0.0.1:$port\",$credentials},"
S3_COMPAT_TARGETS+="{\"name\":\"VersityGW TLS\",\"endpoint\":\"https://127.0.0.1:$tls_port\",$credentials,\"insecureTls\":true}]"
export S3_COMPAT_TARGETS
mise run mac:test:s3-compat

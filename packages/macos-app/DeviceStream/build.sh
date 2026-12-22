#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
target="$PWD/../.build/device-stream"
if [[ "${FUTO_STREAM_PREPARED:-0}" == 1 ]]; then
  test -f "$target/app/apple_info.h"
  test -d "$target/app/vendor"
  cp ./*.go ./*.h "$target/app/"
else
  ./prepare.sh
  (cd "$target/app" && go mod vendor)
fi
cd "$target/app"
if [[ "${1:-}" == test ]]; then
  go test -mod=vendor -c -o ../device-stream-fixture .
else
  go build -mod=vendor -trimpath -o ../device-stream .
fi

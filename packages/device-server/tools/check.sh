#!/usr/bin/env bash
set -euo pipefail
export PATH="/out:$PATH"
cd /src/.build/device-stream/app
go test -mod=vendor -count=1 -v .
go test -mod=vendor -c -o /tmp/device-stream .
cd /src/packages/device-server
python3 -B tools/fixture.py &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
curl --retry 5 --retry-connrefused -fs http://127.0.0.1:9117/meta >/dev/null
go vet ./...
PATH="/tmp:$PATH" FUTO_SYNTHETIC_TEST=1 go test -race -count=1 -v ./...

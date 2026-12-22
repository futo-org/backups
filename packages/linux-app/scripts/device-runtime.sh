#!/usr/bin/env bash
set -euo pipefail
app=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$app/../.." && pwd)
out=$app/build/device-runtime/$1
mkdir -p "$out"
docker build --target device-bundle --platform "linux/$1" -f "$repo/packages/standalone-app/Dockerfile" \
  --output "type=local,dest=$out" "$repo"
test -x "$out/devices"
"$out/runtime/loader" --library-path "$out/runtime" "$out/runtime/idevice_id" --version

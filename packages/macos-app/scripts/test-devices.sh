#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
helpers="${HELPERS_DIR:-/Applications/FUTO Backups.app/Contents/Helpers}"
export FUTO_DEVICES_FIXTURE=1
export FUTO_BACKUPS_RESTIC="$helpers/restic"
export FUTO_BACKUPS_RESTIC_PROXY="$helpers/restic-proxy"
export RESTIC="$FUTO_BACKUPS_RESTIC"
test -x "$RESTIC"
test -x "$FUTO_BACKUPS_RESTIC_PROXY"
tests="${DEVICE_FIXTURES:-../../tools/iphone-backup/tests}"
arch=$(uname -m)
scripts/device-libraries.sh "$arch"
prefix="$PWD/.build/apple-libraries/26.0/$arch"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
unset PKG_CONFIG_PATH
CGO_CFLAGS="-I$prefix/include" CGO_LDFLAGS="-L$prefix/lib" DeviceStream/build.sh test
export FUTO_DEVICE_TEST_HELPER="$PWD/.build/device-stream/device-stream-fixture"
libraries=$(otool -L "$FUTO_DEVICE_TEST_HELPER")
for library in libimobiledevice-1.0 libimobiledevice-glue-1.0 libplist-2.0; do
  if [[ "$libraries" != *"$prefix/lib/$library."* ]]; then
    echo "Device test fixture did not link to $library in $prefix/lib" >&2
    exit 1
  fi
done
"$FUTO_DEVICE_TEST_HELPER" -test.v -test.timeout=180s
python3 -B "$tests/dedup.py"
routeTest=$(mktemp -d)
export FUTO_DEVICE_NETWORK_DIR="$routeTest"
python3 -B -c 'import sys; sys.path.insert(0,sys.argv[1]); from server import Api, http; http.ThreadingHTTPServer(("127.0.0.1", 9117), Api).serve_forever()' "$tests" &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -rf "$routeTest"' EXIT
sleep 1
kill -0 "$pid"
swift test --filter 'Device(Cloud|Library|Schedule|Stream|Tools|Upload)Tests'

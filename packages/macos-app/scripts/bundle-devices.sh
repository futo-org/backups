#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
helpers="${HELPERS_DIR:-/Applications/FUTO Backups.app/Contents/Helpers}"
if [[ ! -x "$helpers/restic" || ! -x "$helpers/restic-proxy" ]]; then
  echo "Set HELPERS_DIR to the directory containing FUTO restic and restic-proxy." >&2
  exit 1
fi
build=(swift build -c release)
if [[ "${UNIVERSAL:-0}" == 1 ]]; then build+=(--arch arm64 --arch x86_64); fi
"${build[@]}" --product FutoDevices
bin=$("${build[@]}" --show-bin-path)
mkdir -p build
stage=$(mktemp -d build/devices.XXXXXX)
trap 'rm -rf "$stage"' EXIT
app="$stage/FUTO Devices.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Helpers" "$app/Contents/Resources"
install -m 0755 "$bin/FutoDevices" "$app/Contents/MacOS/FutoDevices"
install -m 0644 Resources/AppIcon.icns "$app/Contents/Resources/AppIcon.icns"
install -m 0644 Resources/Devices-Info.plist "$app/Contents/Info.plist"
for tool in restic restic-proxy; do
  install -m 0755 "$helpers/$tool" "$app/Contents/Helpers/$tool"
  codesign --force --options runtime --timestamp=none --sign - "$app/Contents/Helpers/$tool"
done
scripts/bundle-device-tools.sh "$app"
codesign --force --options runtime --timestamp=none --sign - "$app"
codesign --verify --deep --strict "$app"
ditto -c -k --keepParent "$app" "$stage/FUTO-Devices-Mac.zip"
rm -rf "build/FUTO Devices.app"
mv "$app" build/
mv "$stage/FUTO-Devices-Mac.zip" build/
echo "Built build/FUTO Devices.app and build/FUTO-Devices-Mac.zip"

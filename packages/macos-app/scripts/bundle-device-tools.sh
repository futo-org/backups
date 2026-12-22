#!/usr/bin/env bash
set -euo pipefail
export MACOSX_DEPLOYMENT_TARGET=26.0
app=$(cd "$1" && pwd)
cd "$(dirname "$0")/.."
identity="${CODESIGN_IDENTITY:--}"
timestamp=--timestamp
if [[ "$identity" == - ]]; then timestamp=--timestamp=none; fi
archs=("$(uname -m)")
if [[ "${UNIVERSAL:-0}" == 1 ]]; then archs=(arm64 x86_64); fi
scripts/device-libraries.sh "${archs[@]}"
base="$PWD/.build/apple-libraries/$MACOSX_DEPLOYMENT_TARGET"
helpers="$app/Contents/Helpers"
frameworks="$app/Contents/Frameworks"
notices="$app/Contents/Resources/DeviceStream"
mkdir -p "$helpers" "$frameworks" "$notices"
tools=(idevice_id idevicepair ideviceinfo idevicebackup2 device-stream)
libraries=(libimobiledevice-1.0.6.dylib libssl.3.dylib libcrypto.3.dylib libusbmuxd-2.0.7.dylib libimobiledevice-glue-1.0.0.dylib libplist-2.0.12.dylib)
for arch in "${archs[@]}"; do
  prefix="$base/$arch"
  export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
  unset PKG_CONFIG_PATH
  goarch=$arch
  if [[ "$arch" == x86_64 ]]; then goarch=amd64; fi
  GOARCH="$goarch" CGO_ENABLED=1 CC="clang -arch $arch" CGO_LDFLAGS="-L$prefix/lib -mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET -Wl,-headerpad_max_install_names" DeviceStream/build.sh
  cp .build/device-stream/device-stream "$prefix/bin/"
  mkdir -p "$prefix/relocated"
  for file in "${tools[@]}" "${libraries[@]}"; do
    source="$prefix/bin/$file"
    if [[ "$file" == *.dylib ]]; then source="$prefix/lib/$file"; fi
    target="$prefix/relocated/$file"
    install -m 0755 "$source" "$target"
    if [[ "$file" == *.dylib ]]; then install_name_tool -id "@rpath/$file" "$target"; fi
    while IFS= read -r dep; do
      case "$dep" in
        /usr/lib/*|/System/*|@rpath/*) ;;
        "$prefix"/lib/*) install_name_tool -change "$dep" "@loader_path/../Frameworks/${dep##*/}" "$target" ;;
        *) echo "Unexpected device dependency $dep" >&2; exit 1 ;;
      esac
    done < <(otool -L "$target" | sed -n '2,$s/^[[:space:]]*\(.*\) (compatibility version.*/\1/p')
  done
done
for file in "${tools[@]}" "${libraries[@]}"; do
  dest="$helpers/$file"
  if [[ "$file" == *.dylib ]]; then dest="$frameworks/$file"; fi
  parts=()
  for arch in "${archs[@]}"; do parts+=("$base/$arch/relocated/$file"); done
  lipo -create "${parts[@]}" -output "$dest"
  lipo "$dest" -verify_arch "${archs[@]}"
  chmod 0755 "$dest"
  if [[ "$identity" == - && "$file" != *.dylib ]]; then
    codesign --force --options runtime "$timestamp" --entitlements Resources/AdHoc.entitlements --sign - "$dest"
  else
    codesign --force --options runtime "$timestamp" --sign "$identity" "$dest"
  fi
done
"$helpers/idevice_id" --version
cp "$prefix"/licenses/* "$notices/"
install -m 0644 .build/device-stream/app/apple_info.h "$notices/libimobiledevice-1.4.0-source.txt"
(
  cd .build/device-stream/app/vendor
  find . -type f \( -name 'LICENSE*' -o -name 'COPYING*' -o -name 'NOTICE*' \) -print | LC_ALL=C sort | while IFS= read -r file; do
    printf '\n%s\n\n' "$file"
    cat "$file"
  done
) > "$notices/Go-licenses.txt"

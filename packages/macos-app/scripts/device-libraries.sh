#!/usr/bin/env bash
set -euo pipefail
export MACOSX_DEPLOYMENT_TARGET=26.0
cd "$(dirname "$0")/.."
work="$PWD/.build/apple-libraries"
mkdir -p "$work"
cd "$work"
fetch() {
  local name="$1" version="$2" hash="$3" file="$1-$2.tar.bz2" url
  if [[ "$name" == openssl ]]; then
    file="openssl-$version.tar.gz"
    url="https://github.com/openssl/openssl/releases/download/openssl-$version/$file"
  else
    url="https://github.com/libimobiledevice/$name/releases/download/$version/$file"
  fi
  if [[ ! -f "$file" ]]; then curl --retry 3 -fsSL "$url" -o "$file.part"; mv "$file.part" "$file"; fi
  echo "$hash  $file" | shasum -a 256 -c -
  sources+=("$file")
}
sources=()
fetch openssl 3.5.10 809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03
fetch libplist 2.8.1 2a1792e5820e1657c173735fde75baeebd6dd967d2ac47be1e3891ddc64ebefa
fetch libimobiledevice-glue 1.3.3 920ce01382a32695f49b23292b4979a03f0afd16c58e8755d8b7f41804acc1a9
fetch libusbmuxd 2.1.1 5546f1aba1c3d1812c2b47d976312d00547d1044b84b6a461323c621f396efce
fetch libtatsu 1.2.0 db7aa8129d942ab176391eb8e175f7bf514fedf738adf7a757e85025bbf28796
fetch libimobiledevice 1.4.0 23cc0077e221c7d991bd0eb02150a0d49199bcca1ddf059edccee9ffd914939d
jobs=$(sysctl -n hw.activecpu)
sdk=$(xcrun --show-sdk-path)
for arch in "$@"; do
  case "$arch" in
    arm64) target=darwin64-arm64-cc; host=aarch64-apple-darwin ;;
    x86_64) target=darwin64-x86_64-cc; host=x86_64-apple-darwin ;;
    *) exit 2 ;;
  esac
  prefix="$work/$MACOSX_DEPLOYMENT_TARGET/$arch"
  export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig:$sdk/usr/lib/pkgconfig"
  unset PKG_CONFIG_PATH
  for file in "${sources[@]}"; do
    [[ ! -e "$prefix/$file.done" ]] || continue
    mkdir -p "$prefix/licenses"
    src=$(mktemp -d "$work/src.XXXXXX")
    tar xf "$file" --strip-components=1 -C "$src"
    (
      cd "$src"
      for license in LICENSE* COPYING*; do
        if [[ -f "$license" ]]; then cp "$license" "$prefix/licenses/$file-$license.txt"; fi
      done
      if [[ "$file" == openssl-* ]]; then
        ./Configure "$target" shared no-tests no-docs no-legacy --prefix="$prefix" --libdir=lib -Wl,-headerpad_max_install_names
        make -j"$jobs" build_sw
        make install_sw
      else
        export CC="clang -arch $arch" CXX="clang++ -arch $arch" LDFLAGS="-Wl,-headerpad_max_install_names"
        export libcurl_CFLAGS="-I$sdk/usr/include" libcurl_LIBS=-lcurl
        ./configure --host="$host" --prefix="$prefix" --disable-static --without-cython --without-readline --disable-tests
        make -j"$jobs"
        make install
      fi
    )
    touch "$prefix/$file.done"
    rm -rf "$src"
  done
done

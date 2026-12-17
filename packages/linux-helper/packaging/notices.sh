#!/usr/bin/env bash
set -euo pipefail

helper=$(cd "$(dirname "$0")/.." && pwd)
cd "$helper"

target=$(rustc -vV | sed -n 's/^host: //p')
metadata=$(cargo metadata --format-version 1 --locked --filter-platform "$target")
separator=$(printf '=%.0s' {1..80})

section() {
  printf '\n%s\n%s\n%s\n%s\n\nSPDX: %s\n' "$separator" "$1" "$2" "$3" "$4"
}

echo "futo-backups-helper is built from the Rust standard library and these crates. Their licences follow."
section "Rust standard library" "$(rustc -V | cut -d' ' -f2)" "https://doc.rust-lang.org/std/" "MIT OR Apache-2.0"
for file in "$(rustc --print sysroot)"/share/doc/rust/licenses/{MIT,Apache-2.0}.txt; do
  printf '\n%s\n\n' "$(basename "$file")"
  sed 's/^Copyright (c) <year> <copyright holders>$/Copyright (c) The Rust Project Contributors/' "$file"
done
cargo tree --locked --target "$target" -e normal --prefix none --format '{p}' |
  sed -E 's/ \(.*\)$//' | LC_ALL=C sort -u |
  while read -r name version; do
    version=${version#v}
    dir=$(jq -r --arg name "$name" --arg version "$version" \
      '.packages[] | select(.name == $name and .version == $version and .source != null) | .manifest_path' <<< "$metadata" | head -n 1)
    [ -n "$dir" ] || continue
    dir=$(dirname "$dir")
    license=$(jq -er --arg name "$name" --arg version "$version" \
      '.packages[] | select(.name == $name and .version == $version and .source != null) | .license' <<< "$metadata")
    section "$name" "$version" "https://crates.io/crates/$name/$version" "$license"
    found=
    for file in "$dir"/LICENSE* "$dir"/LICENCE* "$dir"/COPYING* "$dir"/NOTICE*; do
      [ -f "$file" ] || continue
      found=1
      printf '\n%s\n\n' "$(basename "$file")"
      cat "$file"
    done
    if [ -z "$found" ]; then
      printf '\nThis crate ships no licence file; it is licensed under %s.\n' "$license"
    fi
  done

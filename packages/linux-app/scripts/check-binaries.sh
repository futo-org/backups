#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C

if [ "$#" -lt 2 ]; then
  echo "usage: check-binaries.sh <max-glibc> <file>..." >&2
  exit 2
fi
max=$1
shift

for file in "$@"; do
  elf=$(readelf -W -V -d "$file")
  needed=$(awk -F '[][]' '/\(NEEDED\)/ {print $2}' <<< "$elf")
  while IFS= read -r library; do
    case $library in
      ''|libc.so.6|libm.so.6|ld-linux-x86-64.so.2|ld-linux-aarch64.so.1|libz.so.1|libgcc_s.so.1) ;;
      *)
        echo "$file needs unexpected library $library" >&2
        exit 1
        ;;
    esac
  done <<< "$needed"
  floor=$(awk '$2 == "Name:" && $3 ~ /^GLIBC_/ && $5 != "WEAK" {print $3}' <<< "$elf" | sort -V | tail -n 1)
  echo "$file: ${floor:-no glibc requirement} ${needed//$'\n'/ }"
  if [ -n "$floor" ] && ! printf '%s\n' "$floor" "GLIBC_$max" | sort -VC; then
    echo "$file needs $floor, above GLIBC_$max" >&2
    exit 1
  fi
done

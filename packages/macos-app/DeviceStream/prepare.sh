#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
work="$PWD/../.build/device-stream"
mkdir -p "$work"
pin=520db2dd422dfb223e974d75866d7e200f2ac0be
if [ ! -f "$work/restic-$pin/go.mod" ]; then
  if [ -z "${RESTIC_SOURCE:-}" ]; then
    if [ ! -d "$work/storage.git" ]; then
      git init -q --bare "$work/storage.git"
    fi
    git -C "$work/storage.git" fetch --depth=1 https://github.com/futo-org/restic.git "$pin"
    RESTIC_SOURCE="$work/storage.git"
  fi
  checkout=$(mktemp -d "$work/library.XXXXXX")
  git -C "$RESTIC_SOURCE" archive "$pin" | tar -x -C "$checkout"
  mv "$checkout" "$work/restic-$pin"
fi
if [ ! -f "$work/idevicebackup2.c.orig" ]; then
  curl -fsSL https://raw.githubusercontent.com/libimobiledevice/libimobiledevice/1.4.0/tools/idevicebackup2.c -o "$work/idevicebackup2.c.orig"
fi
echo "298c2d6320bea54ca04572fce9bffa7dca09121922dcdd6133f7342eef00370d  $work/idevicebackup2.c.orig" | shasum -a 256 -c -
mkdir -p "$work/app"
sed -n '1,22p;128,172p;327,551p;636,664p' "$work/idevicebackup2.c.orig" |
  sed 's/^\([[:space:]]*\)printf(/\1fprintf(stderr, /' > "$work/app/apple_info.h"
cp "$work/restic-$pin/go.mod" "$work/restic-$pin/go.sum" "$work/app/"
cp ./*.go ./*.h "$work/app/"
cd "$work/app"
go mod edit -module github.com/restic/restic/futo-devices -require github.com/restic/restic@v0.0.0 -replace github.com/restic/restic=../restic-$pin -require howett.net/plist@v1.0.1
go mod download howett.net/plist

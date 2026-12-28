#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
packages=$(cd "$here/../../../../.." && pwd)
fixtures=$(cd "$here/../../fixtures" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

rsync -a --exclude obj --exclude bin --exclude tests "$packages/desktop-core/" "$work/"
mkdir "$work/oracle"
cp "$here/Oracle.csproj" "$here/Oracle.cs" "$work/oracle/"
mise exec dotnet@11.0.100 -- dotnet run --project "$work/oracle" -p:DesktopPlatform=Linux -p:RunAnalyzers=false -- "$fixtures"

find "$packages/macos-app/Sources/BackupsCore" -name '*.swift' -print0 |
  xargs -0 swiftc -swift-version 6 -o "$work/swift-oracle" "$here/main.swift"
"$work/swift-oracle" "$fixtures"

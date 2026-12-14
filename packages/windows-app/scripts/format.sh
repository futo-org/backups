#!/usr/bin/env bash
set -euo pipefail

package=$(cd "$(dirname "$0")/.." && pwd)
for project in "$package"/src/*/*.csproj "$package"/tests/*/*.csproj; do
  dotnet format "$project" > /dev/null
done

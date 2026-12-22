#!/usr/bin/env bash
# usage: subset-fonts.sh <directory of an unpacked https://github.com/rsms/inter release>
set -euo pipefail

inter=$1
assets=$(cd "$(dirname "$0")" && pwd)

subset() {
  uvx --from fonttools==4.69.1 pyftsubset "$inter/extras/ttf/Inter-$1.ttf" --text="$2" --output-file="$assets/Inter-$1.ttf" \
    --layout-features=kern --no-hinting --name-IDs='*'
}

subset Bold '0123456789.+'
subset SemiBold '0123456789.+MGbps'
subset Medium '0123456789UploadDownload'
subset Regular '0123456789., connectionsLatencyjittermsJanFebMarAprMayJunJulAugSepOctNovDec'
cp "$inter/LICENSE.txt" "$assets/Inter-LICENSE.txt"

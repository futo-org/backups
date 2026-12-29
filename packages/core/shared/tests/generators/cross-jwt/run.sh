#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
CROSS_JWT_DIRECTORY=$(mktemp -d)
export CROSS_JWT_DIRECTORY
trap 'rm -rf "$CROSS_JWT_DIRECTORY"' EXIT

cd "$root"
cargo test --quiet -p backups-shared --test cross_jwt -- --ignored --exact mint
mise exec -- node "$here/verify.mjs"

cp -R packages/hybridjwt "$CROSS_JWT_DIRECTORY/hybridjwt"
cp "$here/cross_test.go.txt" "$CROSS_JWT_DIRECTORY/hybridjwt/cross_test.go"
mise exec -- go -C "$CROSS_JWT_DIRECTORY/hybridjwt" test -count 1 -v -run 'TestCross|TestVerifiesDraftVector' .

cargo test --quiet -p backups-shared --test cross_jwt -- --ignored --exact verify_foreign --nocapture

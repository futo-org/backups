#!/usr/bin/env bash
set -euo pipefail

arch=$1
version=$2
rid=$3
test "$(getconf GNU_LIBC_VERSION)" = "glibc 2.34"
test -x /usr/bin/dbus-daemon
if ldconfig -p | grep -E 'lib(gtk|adwaita)'; then
  echo "the CLI tests require a runner without GTK" >&2
  exit 1
fi

mise run lin:test-cli
REQUIRE_GLIBC_BASELINE=1 mise run lin:publish-cli "$arch" "$version"
(cd ../linux-helper && FUTO_BACKUPS_HELPER_VERSION=$version mise run helper:build)

helper=build/publish-helper/$rid/futo-backups-helper
install -Dm755 ../linux-helper/target/release/futo-backups-helper "$helper"
bash scripts/check-binaries.sh 2.34 "$helper"

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

cargo build --locked --example client
executables=$(cargo test --locked --no-run --test privileged --test dbus 2>&1 | tee /dev/stderr |
  sed -n 's/^ *Executable tests\/[a-z]*\.rs (\(.*\))$/\1/p')
[ -n "$executables" ] || { echo "no test executables found" >&2; exit 1; }
restic=${FUTO_HELPER_TEST_RESTIC:-$(cd ../.. && pwd)/.mise/bin/restic}

had_user=0
sudo getent passwd futohelpertest >/dev/null && had_user=1

failed=0
for executable in $executables; do
  sudo --preserve-env=FUTO_HELPER_ZFS_TESTS,FUTO_HELPER_SWAP_TESTS,FUTO_HELPER_DBUS_TESTS,FUTO_HELPER_DBUS_SNAPSHOT_TESTS,FUTO_HELPER_TEST_DIR \
    env FUTO_HELPER_PRIVILEGED_TESTS=1 FUTO_HELPER_TEST_RESTIC="$restic" "$executable" --test-threads=1 "$@" || failed=1
done
if [ "$had_user" = 0 ] && sudo getent passwd futohelpertest >/dev/null; then
  echo "the D-Bus suite left the futohelpertest account behind" >&2
  failed=1
fi
exit "$failed"

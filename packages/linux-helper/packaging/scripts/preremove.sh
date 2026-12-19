#!/bin/sh
set -e

cleanup() {
  journal=/var/lib/futo-backups-helper/journal.json
  if [ ! -f "$journal" ] || ! grep -q '"items"' "$journal"; then
    return 0
  fi
  if output=$(/usr/libexec/futo-backups/futo-backups-helper --cleanup 2>&1); then
    return 0
  fi
  printf '%s\n' "$output" >&2
  echo "futo-backups-helper: some disk snapshots FUTO Backups made could not be removed. They are listed in $journal." >&2
  echo "Remove them by hand (lvremove, zfs destroy, btrfs subvolume delete), or reinstall futo-backups-helper, which removes them when it next starts or at boot." >&2
}

case "$1" in
  remove | 0)
    if [ -d /run/systemd/system ]; then
      systemctl stop futo-backups-helper.service > /dev/null 2>&1 || true
    fi
    cleanup
    if [ "$1" = 0 ]; then
      systemctl --no-reload disable futo-backups-helper-cleanup.service > /dev/null 2>&1 || true
    fi
    ;;
esac

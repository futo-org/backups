#!/bin/sh

cleanup() {
  journal=/var/lib/futo-backups-helper/journal.json
  if [ ! -f "$journal" ] || ! grep -q '"items"' "$journal"; then
    return 0
  fi
  if output=$(/usr/lib/futo-backups/futo-backups-helper --cleanup 2>&1); then
    return 0
  fi
  printf '%s\n' "$output" >&2
  echo "futo-backups-helper: some disk snapshots FUTO Backups made could not be removed. They are listed in $journal." >&2
  echo "Remove them by hand (lvremove, zfs destroy, btrfs subvolume delete), or reinstall futo-backups-helper, which removes them when it next starts or at boot." >&2
}

systemctl stop futo-backups-helper.service > /dev/null 2>&1 || true
cleanup
systemctl disable futo-backups-helper-cleanup.service > /dev/null 2>&1 || true

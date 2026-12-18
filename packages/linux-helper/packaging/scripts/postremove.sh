#!/bin/sh
set -e

unit=futo-backups-helper-cleanup.service

if [ -d /run/systemd/system ]; then
  systemctl daemon-reload || true
fi
if command -v deb-systemd-helper > /dev/null; then
  case "$1" in
    remove) deb-systemd-helper mask "$unit" > /dev/null || true ;;
    purge)
      deb-systemd-helper purge "$unit" > /dev/null || true
      deb-systemd-helper unmask "$unit" > /dev/null || true
      ;;
  esac
fi
dbus-send --system --type=method_call --dest=org.freedesktop.DBus / org.freedesktop.DBus.ReloadConfig > /dev/null 2>&1 || true

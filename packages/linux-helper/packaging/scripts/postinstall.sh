#!/bin/sh
set -e

unit=futo-backups-helper-cleanup.service

if [ -d /run/systemd/system ]; then
  systemctl daemon-reload || true
fi
case "$1" in
  configure)
    if command -v deb-systemd-helper > /dev/null; then
      deb-systemd-helper unmask "$unit" > /dev/null || true
      if deb-systemd-helper --quiet was-enabled "$unit"; then
        deb-systemd-helper enable "$unit" > /dev/null || true
      else
        deb-systemd-helper update-state "$unit" > /dev/null || true
      fi
    elif [ -z "$2" ]; then
      systemctl enable "$unit" > /dev/null 2>&1 || true
    fi
    ;;
  1) systemctl enable "$unit" > /dev/null 2>&1 || true ;;
esac
dbus-send --system --type=method_call --dest=org.freedesktop.DBus / org.freedesktop.DBus.ReloadConfig > /dev/null 2>&1 || true

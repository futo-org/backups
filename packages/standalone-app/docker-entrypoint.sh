#!/bin/sh
set -e

require_id() {
  case "$2" in
    '' | *[!0-9]*)
      echo "$1 must be a numeric id, got '$2'" >&2
      exit 1
      ;;
  esac
}

if [ "$(id -u)" = 0 ]; then
  PUID=${PUID:-1000}
  PGID=${PGID:-1000}
  require_id PUID "$PUID"
  require_id PGID "$PGID"

  # Only rewrite the account when it changes, so a read-only root filesystem keeps working with the defaults.
  if [ "$(id -u node)" != "$PUID" ] || [ "$(id -g node)" != "$PGID" ]; then
    sed -i "s/^node:x:[0-9]*:[0-9]*:/node:x:$PUID:$PGID:/" /etc/passwd
    sed -i "s/^node:x:[0-9]*:/node:x:$PGID:/" /etc/group
  fi

  state=${YUCCA_STATE_PATH:-/data}
  cache=${YUCCA_CACHE_PATH:-/cache}
  mkdir -p "$state" "$cache"
  # Only what the ids do not own yet, so a restart changes nothing and switching PUID/PGID hands over what an
  # earlier id wrote.
  find /app /home/node -maxdepth 0 \( ! -user "$PUID" -o ! -group "$PGID" \) -exec chown "$PUID:$PGID" {} +
  find "$state" "$cache" /var/lib/futo-device-keys \( ! -user "$PUID" -o ! -group "$PGID" \) -exec chown -h "$PUID:$PGID" {} +
  exec su-exec node "$@"
fi

exec "$@"

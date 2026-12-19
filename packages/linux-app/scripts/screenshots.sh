#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
bin=${FUTO_BACKUPS_BIN:-$here/../src/FutoBackups.Linux/bin/Debug/net11.0/futo-backups}
scratch=${SCRATCH:-$HOME/agent-scratch/$(date +%F)-linux-shots}
settle=${SETTLE:-1.5}
bad='CRITICAL|WARNING \*\*|Theme parser error|Unhandled|unknown property|invalid property|unknown signal|g_object_new'
# GTK 4.24 logs the first when a window hidden from a key shortcut (Ctrl+W) is presented again; a plain GtkApplicationWindow does too.
# GTK 4.14 logs the second when it opens a popover under the sway Ubuntu 24.04 ships, which cannot reposition popups.
# GTK 4.24 logs the third before it shows a file through org.freedesktop.FileManager1 in a session with no OpenURI portal (GDK_DEBUG=no-portals does not skip that probe).
known="gdk_frame_timings_throttling_hint: runtime check failed|Compositor doesn't support moving popups, relying on remapping|Not a supported version of the OpenURI portal: 0"

pause() { read -rt "$1" <> <(:) || true; }

call() {
  gdbus call --session --dest org.futo.Backups --object-path /org/futo/Backups \
    --method org.freedesktop.Application.ActivateAction "$1" "$2" '{}' >/dev/null
}

wait_for() {
  for _ in $(seq 100); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    pause 0.1
  done
  return 1
}

app_windows() {
  swaymsg -t get_tree | grep -c '"app_id": "org.futo.Backups"' || true
}

app_processes() {
  local binary count=0 process
  binary=$(realpath "$bin")
  for process in /proc/[0-9]*; do
    [ "$(readlink "$process/exe" 2>/dev/null)" = "$binary" ] || continue
    if tr '\0' '\n' <"$process/environ" 2>/dev/null | grep -qxF "XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR"; then
      count=$((count + 1))
    fi
  done
  echo "$count"
}

expect() {
  if [ "$2" != "$3" ]; then
    echo "expected $1 to be $3, it was $2" >&2
    return 1
  fi
}

reap() {
  local status=0
  wait "$APP_PID" || status=$?
  app=''
  expect "the exit status of futo-backups" "$status" "${1:-0}"
}

await_exit() {
  if wait_for sh -c "! kill -0 $APP_PID 2>/dev/null"; then
    reap "${2:-0}"
    return
  fi
  echo "futo-backups did not quit on $1" >&2
  kill -KILL "$APP_PID" 2>/dev/null || true
  wait "$APP_PID" 2>/dev/null || true
  app=''
  return 1
}

app_on_bus() {
  gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
    --method org.freedesktop.DBus.NameHasOwner org.futo.Backups | grep -q true
}

run_steps() {
  local out=$1 variant=$2 steps=$3 step
  IFS=';' read -ra parts <<<"$steps"
  for step in "${parts[@]}"; do
    step=$(sed 's/^ *//; s/ *$//' <<<"$step")
    [ -n "$step" ] || continue
    if ! run_step "$out" "$variant" "$step"; then
      echo "step failed: $step" >&2
      return 1
    fi
  done
}

run_step() {
  local out=$1 variant=$2 step=$3 verb argument started running launch_log warning
  verb=${step%% *}
  argument=${step#"$verb"}
  argument=${argument# }
  argument=${argument//@OUT@/$out}
  argument=${argument//@VARIANT@/$variant}
  case $verb in
    goto | flow | dialog | state | scroll | folders | settings | snapshots)
      call "debug-$verb" "[<'$argument'>]" || return 1
      pause "$settle"
      ;;
    action)
      call "$argument" '[]' || return 1
      pause "$settle"
      ;;
    wait) pause "$argument" ;;
    shot) grim "$out/$argument-$variant.png" || return 1 ;;
    press)
      /usr/bin/python3 "$here/atspi-dump.py" --press "$argument" || return 1
      pause "$settle"
      ;;
    absent) /usr/bin/python3 "$here/atspi-dump.py" --absent "$argument" || return 1 ;;
    atspi) /usr/bin/python3 "$here/atspi-dump.py" >"$out/$argument-$variant.atspi.txt" || return 1 ;;
    contrast)
      call debug-state "[<'text-report:$root/secondary-text.txt'>]" || return 1
      pause "$settle"
      grim -t ppm "$root/secondary-text.ppm" || return 1
      call debug-state "[<'text-hidden:yes'>]" || return 1
      pause "$settle"
      grim -t ppm "$root/secondary-text-hidden.ppm" || return 1
      call debug-state "[<'text-hidden:no'>]" || return 1
      echo "contrast $argument:" >>"$out/checks-$variant.txt"
      /usr/bin/python3 "$here/contrast.py" "$root/secondary-text.ppm" "$root/secondary-text-hidden.ppm" "$root/secondary-text.txt" >>"$out/checks-$variant.txt" 2>&1 || return 1
      ;;
    listen)
      : >"$argument"
      /usr/bin/python3 "$here/atspi-dump.py" --listen "$argument" &
      listener=$!
      pause "$settle"
      ;;
    key)
      "$WTYPE" -s 200 $argument || return 1
      pause "$settle"
      ;;
    hold)
      # A headless seat has a keyboard only while a wtype runs, and GTK counts the window as active only while it has one.
      "$WTYPE" -s "$((argument * 1000))" >/dev/null 2>&1 &
      holder=$!
      pause "$settle"
      ;;
    tray)
      echo "tray $argument:" >>"$out/checks-$variant.txt"
      /usr/bin/python3 "$here/tray-check.py" $argument >>"$out/checks-$variant.txt" || return 1
      pause "$settle"
      ;;
    launch | solo)
      started=$SECONDS
      launch_log=$(mktemp "${log%.log}-$verb.XXXXXX.log") || return 1
      local -a command=(timeout 10)
      if [ "$verb" = solo ]; then
        command=(env -u DBUS_SESSION_BUS_ADDRESS "${command[@]}")
      fi
      "${command[@]}" "$bin" --mock $argument >"$launch_log" 2>&1 || return 1
      if warning=$(log_warning "$launch_log"); then
        echo "$launch_log: $warning" >&2
        return 1
      fi
      echo "$verb $argument: exited after $((SECONDS - started)) s" >>"$out/checks-$variant.txt"
      pause "$settle"
      ;;
    exec)
      echo "exec $argument:" >>"$out/checks-$variant.txt"
      sh -c "$argument" >>"$out/checks-$variant.txt" 2>&1 || return 1
      ;;
    windows)
      expect windows "$(app_windows)" "$argument" || return 1
      echo "windows: $argument" >>"$out/checks-$variant.txt"
      ;;
    processes)
      expect processes "$(app_processes)" "$argument" || return 1
      echo "processes: $argument" >>"$out/checks-$variant.txt"
      ;;
    close)
      swaymsg '[app_id="org.futo.Backups"] kill' >/dev/null || return 1
      pause "$settle"
      ;;
    alive)
      running=no
      kill -0 "$APP_PID" 2>/dev/null && running=yes
      expect "futo-backups running" "$running" "$argument" || return 1
      if [ "$argument" = no ]; then
        reap || return 1
      fi
      echo "alive: $argument" >>"$out/checks-$variant.txt"
      ;;
    signal)
      started=$SECONDS
      kill "-$argument" "$APP_PID" || return 1
      await_exit "SIG$argument" || return 1
      echo "signal $argument: exited after $((SECONDS - started)) s" >>"$out/checks-$variant.txt"
      ;;
    exits)
      await_exit "its own" "$argument" || return 1
      echo "exits: $argument" >>"$out/checks-$variant.txt"
      ;;
    *)
      echo "unknown step: $step" >&2
      return 1
      ;;
  esac
}

log_warning() {
  local warnings
  warnings=$(grep -Ev "$known" "$1" | grep -E "$bad") || true
  [ -n "$warnings" ] || return 1
  echo "${warnings%%$'\n'*}"
}

session() {
  local out=$1 name=$2 settings=$3 steps=$4
  local size=wide scheme=light contrast='' icons=${DEFAULT_ICONS:-} accent='' tray='' files='' helper='' arguments='' scale=1 text='' animations='' state='' token
  local -a extra=()
  for token in $settings; do
    case $token in
      size=*) size=${token#*=} ;;
      scheme=*) scheme=${token#*=} ;;
      contrast=*) contrast=${token#*=} ;;
      icons=*) icons=${token#*=} ;;
      accent=*) accent=${token#*=} ;;
      tray=*) tray=${token#*=} ;;
      files=*) files=${token#*=} ;;
      helper=*) helper=${token#*=} ;;
      args=*) arguments=${token#*=} ;;
      scale=*) scale=${token#*=} ;;
      text=*) text=${token#*=} ;;
      animations=*) animations=${token#*=} ;;
      state=*) state=${token#*=} ;;
      *=*) extra+=("$token") ;;
    esac
  done
  local variant=$size-$scheme${contrast:+-hc}${icons:+-$icons}${text:+-text$text}${animations:+-animations-$animations}
  [ "$scale" = 1 ] || variant=$variant-${scale}x
  local digest
  digest=$(printf '%s\0' "$settings" "$icons" | sha256sum)
  variant=${variant//[!a-zA-Z0-9._-]/_}-${digest:0:16}
  local root
  root=$(mktemp -d "$scratch/s.XXXXXX")
  mkdir -m 700 "$root/run"
  local state_home=$root/state
  [ "$state" = home ] && state_home=$root/home/.local/state
  mkdir -p "$root/home/"{Desktop,Documents,Downloads,Music,Pictures,Videos} "$root/config/gtk-4.0" "$state_home" "$root/cache" "$root/tmp"
  if [ -n "$icons" ] || [ -n "$text" ] || [ -n "$animations" ]; then
    printf '[Settings]\n' >"$root/config/gtk-4.0/settings.ini"
  fi
  if [ -n "$text" ]; then
    # GTK 4.24 under GDK_DEBUG=no-portals leaves GSettings' text-scaling-factor unread, so the scale also goes in as GTK's own DPI setting.
    awk -v scale="$text" 'BEGIN { printf "gtk-xft-dpi=%d\n", 96 * 1024 * scale }' >>"$root/config/gtk-4.0/settings.ini"
  fi
  if [ -n "$icons" ]; then
    printf 'gtk-icon-theme-name=%s\n' "$icons" >>"$root/config/gtk-4.0/settings.ini"
  fi
  if [ -n "$icons" ] || [ -n "$text" ]; then
    # GTK on Wayland takes the icon theme from org.gnome.desktop.interface whenever that schema is installed, and GTK 4.14 takes the text scale from it.
    mkdir -p "$root/config/glib-2.0/settings"
    printf '[org/gnome/desktop/interface]\n' >"$root/config/glib-2.0/settings/keyfile"
    if [ -n "$icons" ]; then
      printf "icon-theme='%s'\n" "$icons" >>"$root/config/glib-2.0/settings/keyfile"
    fi
    if [ -n "$text" ]; then
      printf 'text-scaling-factor=%s\n' "$text" >>"$root/config/glib-2.0/settings/keyfile"
    fi
  fi
  if [ "$animations" = off ]; then
    printf 'gtk-enable-animations=false\n' >>"$root/config/gtk-4.0/settings.ini"
    mkdir -p "$root/config/glib-2.0/settings"
    [ -s "$root/config/glib-2.0/settings/keyfile" ] || printf '[org/gnome/desktop/interface]\n' >"$root/config/glib-2.0/settings/keyfile"
    printf 'enable-animations=false\n' >>"$root/config/glib-2.0/settings/keyfile"
  fi
  local width=1100 height=760
  case $size in
    narrow) width=400 ;;
    min) width=360 ;;
  esac
  printf 'output HEADLESS-1 resolution %sx%s scale %s\ndefault_border none\n' "$((width * scale))" "$((height * scale))" "$scale" >"$root/sway.conf"
  local -a environment=(
    "HOME=$root/home" "XDG_RUNTIME_DIR=$root/run" "XDG_CONFIG_HOME=$root/config" "XDG_STATE_HOME=$state_home"
    "XDG_CACHE_HOME=$root/cache" "TMPDIR=$root/tmp" "PATH=/usr/local/bin:/usr/bin:/bin" "LANG=${LANG:-C.UTF-8}"
    "FUTO_BACKUPS_BIN=$bin" "SETTLE=$settle" "SCRATCH=$scratch" "WTYPE=${WTYPE:-wtype}"
    WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1 GSK_RENDERER=cairo GDK_DEBUG=no-portals GSETTINGS_BACKEND=keyfile
    "ADW_DEBUG_COLOR_SCHEME=prefer-$scheme"
  )
  [ -n "$contrast" ] && environment+=(ADW_DEBUG_HIGH_CONTRAST=1)
  [ -n "$accent" ] && environment+=("ADW_DEBUG_ACCENT_COLOR=$accent")
  [ -n "${DOTNET_ROOT:-}" ] && environment+=("DOTNET_ROOT=$DOTNET_ROOT")
  local log="$out/$name-$variant.log"
  if ! env -i "${environment[@]}" dbus-run-session -- "$0" --session "$root" "$out" "$variant" "$log" "$tray" "$files" "$helper" "$arguments" "$steps" "${extra[@]}" 2>"$root/session.log"; then
    echo "FAIL $name-$variant: $(grep -v dbus-daemon "$root/session.log" | tail -3)" >&2
    return 1
  fi
  local warning
  if warning=$(log_warning "$log"); then
    echo "FAIL $name-$variant: $warning" >&2
    return 1
  fi
  echo "ok   $name-$variant"
}

cleanup() {
  local pid
  for pid in ${app:-} ${listener:-} ${holder:-} ${watcher:-} ${file_manager:-} ${snapshot_helper:-} ${registry:-} ${bus:-}; do
    kill "$pid" 2>/dev/null || true
  done
  if [ -n "${app:-}" ]; then
    wait_for sh -c "! kill -0 $app 2>/dev/null" || kill -KILL "$app" 2>/dev/null || true
  fi
  if [ -n "${sway:-}" ]; then
    swaymsg exit >/dev/null 2>&1 || true
    wait_for sh -c "! kill -0 $sway 2>/dev/null" || kill -9 "$sway" 2>/dev/null || true
  fi
}

inside() {
  local root=$1 out=$2 variant=$3 log=$4 tray=$5 files=$6 helper=$7 arguments=$8 steps=$9
  shift 9
  local directory
  trap cleanup EXIT
  for directory in /usr/libexec /usr/lib/at-spi2-core /usr/lib; do
    if [ -x "$directory/at-spi-bus-launcher" ] && [ -x "$directory/at-spi2-registryd" ]; then
      "$directory/at-spi-bus-launcher" --launch-immediately >"$root/a11y.log" 2>&1 &
      bus=$!
      wait_for gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus --method org.a11y.Bus.GetAddress
      "$directory/at-spi2-registryd" >>"$root/a11y.log" 2>&1 &
      registry=$!
      break
    fi
  done
  sway -c "$root/sway.conf" >"$root/sway.log" 2>&1 &
  sway=$!
  wait_for compgen -G "$root/run/wayland-[0-9]"
  WAYLAND_DISPLAY=$(basename "$(compgen -G "$root/run/wayland-[0-9]" | head -1)")
  export WAYLAND_DISPLAY
  wait_for compgen -G "$root/run/sway-ipc.*.sock"
  SWAYSOCK=$(compgen -G "$root/run/sway-ipc.*.sock" | head -1)
  export SWAYSOCK
  if [ "$tray" = yes ]; then
    /usr/bin/python3 "$here/tray-check.py" watch "$root/tray-items" >"$root/watcher.log" 2>&1 &
    watcher=$!
    wait_for test -e "$root/tray-items"
    export TRAY_ITEMS="$root/tray-items"
  fi
  if [ "$files" = yes ]; then
    /usr/bin/python3 "$here/file-manager.py" "$root/file-manager-calls" >"$root/file-manager.log" 2>&1 &
    file_manager=$!
    wait_for test -e "$root/file-manager-calls"
    export FILE_MANAGER_CALLS="$root/file-manager-calls"
  fi
  if [ -n "$helper" ]; then
    /usr/bin/python3 "$here/fake-snapshot-helper.py" "$root/helper-calls" "$helper" >"$root/snapshot-helper.log" 2>&1 &
    snapshot_helper=$!
    wait_for test -e "$root/helper-calls"
    export HELPER_CALLS="$root/helper-calls" FUTO_BACKUPS_MOCK_HELPER_BUS=session
  fi
  env --default-signal=INT "$@" "$bin" --mock $arguments >"$log" 2>&1 &
  app=$!
  export APP_PID=$app
  if ! wait_for app_on_bus; then
    echo "futo-backups did not start" >&2
    return 1
  fi
  pause "$settle"
  local status=0
  run_steps "$out" "$variant" "$steps" || status=$?
  if [ -n "$app" ]; then
    kill "$app" 2>/dev/null || true
    await_exit SIGTERM || status=1
  fi
  return $status
}

expand() {
  local name=$1 done_settings=$2 rest=$3 steps=$4
  local token=${rest%% *}
  if [ -z "$rest" ]; then
    session "$out" "$name" "$done_settings" "$steps"
    return
  fi
  local remaining=''
  [ "$token" != "$rest" ] && remaining=${rest#* }
  local key=${token%%=*} value=${token#*=} each status=0
  IFS=',' read -ra values <<<"$value"
  for each in "${values[@]}"; do
    expand "$name" "$done_settings $key=$each" "$remaining" "$steps" || status=1
  done
  return $status
}

if [ "${BASH_SOURCE[0]}" != "$0" ]; then return; fi

if [ "${1:-}" = --session ]; then
  shift
  inside "$@"
  exit
fi

if [ "${1:-}" = --check-log ]; then
  log_warning "${2:?usage: screenshots.sh --check-log <log>}"
  exit
fi

out=$(realpath -m "${1:?usage: screenshots.sh <out-dir> <scenario-file>...}")
shift
[ $# -gt 0 ] || set -- "$here"/scenarios/*.txt
mkdir -p "$out" "$scratch"
failed=0
for scenarios in "$@"; do
  while IFS='|' read -r name settings steps; do
    name=$(sed 's/^ *//; s/ *$//' <<<"$name")
    case $name in '' | '#'*) continue ;; esac
    settings=$(sed 's/^ *//; s/ *$//' <<<"$settings")
    expand "$name" '' "$settings" "$steps" || failed=1
  done <"$scenarios"
done
exit $failed

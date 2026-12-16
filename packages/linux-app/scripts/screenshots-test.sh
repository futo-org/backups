#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
logs=$(mktemp -d "${TMPDIR:-/tmp}/futo-shots-test.XXXXXX")
trap 'rm -rf "$logs"' EXIT
warning='(org.futo.Backups:1): Gtk-WARNING **: 12:00:00.000: Trying to measure GtkLabel 0x55d0c0a0b0c0 for width of 300, but it needs at least 320'
allowed='(org.futo.Backups:1): Gdk-CRITICAL **: 12:00:00.000: gdk_frame_timings_throttling_hint: runtime check failed'
failed=0

padding() {
  seq -f 'info: line %g of the ordinary output of futo-backups' "$1"
}

expect_warning() {
  local printed
  if ! printed=$(bash "$here/screenshots.sh" --check-log "$logs/$1"); then
    echo "FAIL $1: no warning found" >&2
    failed=1
  elif [ "$printed" != "$warning" ]; then
    echo "FAIL $1: reported $printed" >&2
    failed=1
  else
    echo "ok   $1"
  fi
}

expect_clean() {
  local printed
  if printed=$(bash "$here/screenshots.sh" --check-log "$logs/$1"); then
    echo "FAIL $1: reported $printed" >&2
    failed=1
  else
    echo "ok   $1"
  fi
}

for _ in $(seq 1500); do echo "$warning"; done >"$logs/flood.log"
{
  echo "$warning"
  padding 4000
} >"$logs/early.log"
{
  padding 2000
  echo "$allowed"
  padding 2000
} >"$logs/allowed.log"
{
  cat "$logs/allowed.log"
  echo "$warning"
} >"$logs/last.log"

expect_warning flood.log
expect_warning early.log
expect_clean allowed.log
expect_warning last.log

source "$here/screenshots.sh"

launch_checks() (
  local out="$logs/launch" log="$logs/launch/primary.log"
  mkdir -p "$out"
  settle=0
  bin="$out/fake-app"
  cat >"$bin" <<'EOF'
#!/usr/bin/env bash
if [ "$2" = warn ]; then echo 'Gtk-WARNING **: example warning'; fi
EOF
  chmod +x "$bin"

  run_step "$out" test "launch clean" || return 1
  if run_step "$out" test "launch warn" 2>"$out/warning"; then
    return 1
  fi
  grep -qF 'Gtk-WARNING **' "$out/warning" || return 1

  run_step "$out" test "solo clean" || return 1
  if run_step "$out" test "solo warn" 2>"$out/warning"; then
    return 1
  fi
  grep -qF 'Gtk-WARNING **' "$out/warning"
)

variant_checks() (
  out="$logs/variants"
  scratch="$logs/scratch"
  mkdir -p "$out" "$scratch"
  env() {
    while [ "$1" != --session ]; do shift; done
    touch "$5"
  }

  expand test '' 'accent=blue,pink EXAMPLE=a/b,a-b' '' || return 1
  local -a artifacts=("$out"/test-*.log)
  [ "${#artifacts[@]}" -eq 4 ]
)

scenario_file_checks() (
  local repo="$logs/repo" app="$logs/repo/packages/linux-app" drivers="$logs/drivers"
  mkdir -p "$app/scripts" "$app/build/notices/linux-x64" "$repo/packages/desktop-core/build/helpers/x64" \
    "$drivers" "$logs/first" "$logs/second"
  touch "$app/build/notices/linux-x64/THIRD-PARTY-NOTICES.txt" "$repo/packages/desktop-core/build/helpers/x64/"{restic,restic-proxy}
  cp "$here/u2404-check.sh" "$app/scripts/"
  printf 'first\n' > "$logs/first/custom scenario.txt"
  printf 'second\n' > "$logs/second/custom scenario.txt"
  cat > "$drivers/docker" <<'EOF'
#!/usr/bin/env bash
set -eu
for argument; do
  case $argument in
    *:/scenarios:ro) staged=${argument%:/scenarios:ro} ;;
  esac
done
files=("${@: -2}")
[[ ${files[0]} = /scenarios/* && ${files[1]} = /scenarios/* ]] &&
  grep -qxF first "$staged/${files[0]#/scenarios/}" && grep -qxF second "$staged/${files[1]#/scenarios/}"
EOF
  chmod +x "$drivers/docker"
  DOTNET_ROOT="$logs" NUGET_PACKAGES="$logs" PATH="$drivers:$PATH" bash "$app/scripts/u2404-check.sh" \
    "$logs/container-out" "$logs/first/custom scenario.txt" "$logs/second/custom scenario.txt"
)

if launch_checks; then
  echo 'ok   secondary launch warnings'
else
  echo 'FAIL secondary launch warnings' >&2
  failed=1
fi

if variant_checks; then
  echo 'ok   distinct variants'
else
  echo 'FAIL distinct variants' >&2
  failed=1
fi

if scenario_file_checks; then
  echo 'ok   external container scenarios'
else
  echo 'FAIL external container scenarios' >&2
  failed=1
fi

exit $failed

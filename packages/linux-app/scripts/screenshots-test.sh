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

label() {
  /usr/bin/python3 - "$logs/$1" "$2" "$3" <<'EOF'
import sys

path, glyph, under = sys.argv[1], bytes.fromhex(sys.argv[2]), bytes.fromhex(sys.argv[3])
white, black = b"\xff\xff\xff", b"\x00\x00\x00"
for name, text in (("shown", glyph), ("hidden", under)):
    rows = [black + white * 4 + text * 4 + white * 3 for _ in range(6)]
    with open(f"{path}-{name}.ppm", "wb") as image:
        image.write(b"P6\n12 6\n255\n" + b"".join(rows))
with open(f"{path}.txt", "w", encoding="utf-8") as report:
    report.write("0 0 12 6 dim-label sample\n")
EOF
}

expect_contrast() {
  local status=0
  label "$1" "$2" "$4"
  /usr/bin/python3 "$here/contrast.py" "$logs/$1-shown.ppm" "$logs/$1-hidden.ppm" "$logs/$1.txt" >/dev/null 2>&1 || status=$?
  if { [ "$3" = pass ] && [ "$status" -ne 0 ]; } || { [ "$3" = fail ] && [ "$status" -eq 0 ]; }; then
    echo "FAIL $1: the contrast check did not $3" >&2
    failed=1
  else
    echo "ok   $1"
  fi
}

expect_contrast grey-beside-a-black-edge a0a0a0 fail ffffff
expect_contrast dark-grey 595959 pass ffffff
expect_contrast black-on-charcoal-inside-white-padding 000000 fail 333333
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

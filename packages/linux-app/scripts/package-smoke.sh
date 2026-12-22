#!/usr/bin/env bash
set -euo pipefail

usage="usage: package-smoke.sh server <packages dir> | packages <packages dir> [previous packages dir] | repository <repository dir>"
mode=${1:?$usage}
dir=$(cd "${2:?$usage}" && pwd)

case "$(uname -m)" in
  x86_64) deb_arch=amd64 rpm_arch=x86_64 ;;
  aarch64) deb_arch=arm64 rpm_arch=aarch64 ;;
  *)
    echo "no packages for $(uname -m)" >&2
    exit 1
    ;;
esac

startup='
set -eu
status=0
timeout 15 xvfb-run -a dbus-run-session -- futo-backups > /tmp/futo-backups.log 2>&1 || status=$?
if [ "$status" != 124 ] || grep -qE "Unhandled exception|futo-backups could not start" /tmp/futo-backups.log; then
  cat /tmp/futo-backups.log >&2
  echo "futo-backups did not keep running under a virtual display (exit $status)" >&2
  exit 1
fi
'
cli_checks='
set -eu
lib=/usr/lib/futo-backups
cli_dir=$lib
if command -v rpm > /dev/null && rpm -q futo-backups-cli > /dev/null; then
  cli_dir=/usr/libexec/futo-backups
  test ! -e "$lib/futo-backups-cli"
fi
launcher=$(sed -n "s/^ExecStart=\([^ ]*\) daemon$/\1/p" /usr/lib/systemd/system/futo-backups.service)
test "$launcher" = /usr/bin/futo-backups-cli
test "$(readlink -f "$launcher")" = "$cli_dir/futo-backups-cli"
test "$(readlink -f "$lib/restic")" = "$cli_dir/Helpers/restic"
"$lib/restic" version
test -s "$lib/LICENSE.txt"
test -s "$lib/futo-backups-cli.THIRD-PARTY-NOTICES.txt"
test -x /usr/bin/futo-backups-devices
test -s /usr/lib/systemd/user/futo-backups-devices.service
runtime=$cli_dir/Helpers/runtime
test -x "$runtime/device-stream"
"$runtime/loader" --library-path "$runtime" "$runtime/idevice_id" --version
if command -v pacman > /dev/null; then
  pacman -Qlq futo-backups-cli | grep -qxF /usr/share/doc/futo-backups-cli/copyright
else
  test -s /usr/share/doc/futo-backups-cli/copyright
fi
test -s /usr/lib/systemd/system/futo-backups.service
test ! -L /etc/systemd/system/multi-user.target.wants/futo-backups.service
if command -v systemd-analyze > /dev/null; then
  systemd-analyze verify futo-backups.service
fi
owned_by_cli() {
  if command -v dpkg-query > /dev/null; then
    test "$(dpkg-query -S "$1")" = "futo-backups-cli: $1"
  elif command -v pacman > /dev/null; then
    test "$(pacman -Qqo "$1")" = futo-backups-cli
  else
    test "$(rpm -qf --qf "%{NAME}" "$1")" = futo-backups-cli
  fi
}
for path in "$launcher" "$cli_dir/futo-backups-cli" "$lib/restic" "$lib/LICENSE.txt"; do
  owned_by_cli "$path"
done
for tool in restic restic-proxy; do
  test -x "$cli_dir/Helpers/$tool"
  test "$(readlink -f "$lib/Helpers/$tool")" = "$cli_dir/Helpers/$tool"
  owned_by_cli "$lib/Helpers/$tool"
  if [ "$cli_dir" != "$lib" ]; then owned_by_cli "$cli_dir/Helpers/$tool"; fi
done
if command -v dpkg-query > /dev/null; then
  owned_by_cli /usr/share/futo-backups/repository/futo-backups.asc
  owned_by_cli /usr/share/futo-backups/repository/futo-backups.sources
  version=$(dpkg-query -W -f="\${Version}" futo-backups-cli)
elif command -v pacman > /dev/null; then
  version=$(pacman -Q futo-backups-cli | cut -d" " -f2)
else
  owned_by_cli /etc/yum.repos.d/futo-backups.repo
  owned_by_cli /etc/zypp/repos.d/futo-backups.repo
  version=$(rpm -q --qf "%{VERSION}" futo-backups-cli)
fi
test "$(env -i /usr/bin/futo-backups-cli version)" = "${version%-*}"
'
helper_unit=$(dirname "$0")/../../linux-helper/data/futo-backups-helper.service
helper=$(sed -n 's/^ExecStart=//p' "$helper_unit")
helper_checks="helper=$helper"'
if command -v pacman > /dev/null; then
  helper=/usr/lib/futo-backups/futo-backups-helper
fi
test -x "$helper" || { echo "missing executable $helper" >&2; exit 1; }
grep -qxF "ExecStart=$helper" /usr/lib/systemd/system/futo-backups-helper.service
grep -qxF "ExecStart=$helper --cleanup" /usr/lib/systemd/system/futo-backups-helper-cleanup.service
grep -qxF "Exec=$helper" /usr/share/dbus-1/system-services/org.futo.Backups.Helper1.service
if command -v dpkg-query > /dev/null; then
  packaged=$(dpkg-query -W -f="\${Version}" futo-backups-helper)
elif command -v pacman > /dev/null; then
  packaged=$(pacman -Q futo-backups-helper | cut -d" " -f2)
else
  packaged=$(rpm -q --qf "%{VERSION}" futo-backups-helper)
fi
packaged=${packaged%-*}
reported=$("$helper" --version)
test "$reported" = "futo-backups-helper $packaged" || { echo "the helper reports \"$reported\", not its package version $packaged" >&2; exit 1; }
if command -v dpkg-query > /dev/null; then
  dpkg-query -W -f="\${Depends}\n" futo-backups-helper | tr "," "\n" | sed "s/^ *//; s/ *$//" |
    grep -xF "futo-backups-cli (>= $packaged)" ||
    { echo "the deb helper must require at least futo-backups-cli $packaged" >&2; exit 1; }
elif command -v rpm > /dev/null; then
  rpm -q --requires futo-backups-helper | grep -xF "futo-backups-cli >= $packaged" ||
    { echo "the rpm helper must require at least futo-backups-cli $packaged" >&2; exit 1; }
fi
helper_notices=/usr/lib/futo-backups/futo-backups-helper.THIRD-PARTY-NOTICES.txt
test -s "$helper_notices" || { echo "missing $helper_notices" >&2; exit 1; }
grep -qxF "Rust standard library" "$helper_notices"
grep -q "^https://crates.io/crates/" "$helper_notices"
grep -q "^SPDX: " "$helper_notices"
'
server_checks="$cli_checks$helper_checks"'
test ! -e /usr/bin/futo-backups
test ! -e /usr/share/applications/org.futo.Backups.desktop
libraries=$(ldconfig -p)
if grep -E "lib(gtk-4|adwaita)" <<< "$libraries"; then
  echo "the server installation pulled in GTK" >&2
  exit 1
fi
grep -F "libssl.so." <<< "$libraries"
test -s /etc/ssl/certs/ca-certificates.crt || test -s /etc/pki/tls/certs/ca-bundle.crt
status=0
result=$(env -i /usr/bin/futo-backups-cli status --json) || status=$?
test "$status" = 3
grep -F "\"setUp\":false" <<< "$result"
status=0
result=$(env -i /usr/bin/futo-backups-cli doctor --json) || status=$?
test "$status" = 0 || test "$status" = 1
grep -F "\"id\":\"server\"" <<< "$result"
'
checks="$cli_checks$helper_checks"'
test -x /usr/lib/futo-backups/futo-backups
test "$(readlink -f /usr/bin/futo-backups)" = /usr/lib/futo-backups/futo-backups
for file in /usr/share/applications/org.futo.Backups.desktop /usr/share/metainfo/org.futo.Backups.metainfo.xml \
  /usr/share/dbus-1/services/org.futo.Backups.service /usr/share/icons/hicolor/scalable/apps/org.futo.Backups.svg \
  /usr/share/icons/hicolor/symbolic/apps/org.futo.Backups-symbolic.svg /usr/lib/futo-backups/THIRD-PARTY-NOTICES.txt \
  /usr/lib/systemd/system/futo-backups-helper.service /usr/lib/systemd/system/futo-backups-helper-cleanup.service \
  /usr/share/dbus-1/system-services/org.futo.Backups.Helper1.service /usr/share/dbus-1/system.d/org.futo.Backups.Helper1.conf \
  /usr/share/polkit-1/actions/org.futo.backups.policy; do
  test -s "$file" || { echo "missing $file" >&2; exit 1; }
done
service_binary=$(sed -n "s/^Exec=\([^ ]*\).*/\1/p" /usr/share/dbus-1/services/org.futo.Backups.service)
test -x "$service_binary" || { echo "the D-Bus service starts $service_binary, which is not installed" >&2; exit 1; }
echo "installed files check out"
'"$startup"
selinux_check='
check_executable_context() {
  resolved=$(readlink -f "$1")
  context=$(matchpathcon -n -f /etc/selinux/targeted/contexts/files/file_contexts "$resolved")
  case "$context" in
    *:bin_t:*) echo "$resolved defaults to $context" ;;
    *) echo "$resolved defaults to $context, expected bin_t" >&2; exit 1 ;;
  esac
}
check_executable_context "$launcher"
check_executable_context /usr/bin/futo-backups-devices
check_executable_context /usr/libexec/futo-backups/Helpers/runtime/loader
check_executable_context "$lib/Helpers/restic"
check_executable_context "$lib/Helpers/restic-proxy"
if [ "$helper" = /usr/libexec/futo-backups/futo-backups-helper ]; then
  check_executable_context "$helper"
fi
'
validate='
set -eu
desktop-file-validate /usr/share/applications/org.futo.Backups.desktop
appstreamcli validate --no-net /usr/share/metainfo/org.futo.Backups.metainfo.xml
'
activation='
set -eu
status=0
xvfb-run -a dbus-run-session -- sh -c "
  set -eu
  dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.ListActivatableNames |
    grep -qF \"string \\\"org.futo.Backups\\\"\" || { echo \"the session bus cannot start org.futo.Backups\" >&2; exit 1; }
  dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.StartServiceByName \
    string:org.futo.Backups uint32:0 > /dev/null
  dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.NameHasOwner \
    string:org.futo.Backups | grep -q \"boolean true\" || { echo \"org.futo.Backups did not start on the session bus\" >&2; exit 1; }
" > /tmp/activation.log 2>&1 || status=$?
if [ "$status" != 0 ]; then
  cat /tmp/activation.log >&2
  exit 1
fi
echo "the session bus starts org.futo.Backups"
'
gone='
set -eu
for path in /usr/lib/futo-backups /usr/libexec/futo-backups /usr/bin/futo-backups-cli /usr/lib/systemd/system/futo-backups.service \
  "$helper" "$helper_notices" /usr/bin/futo-backups /usr/share/applications/org.futo.Backups.desktop \
  /usr/share/dbus-1/services/org.futo.Backups.service /usr/lib/systemd/system/futo-backups-helper.service; do
  if [ -e "$path" ] || [ -L "$path" ]; then echo "$path is still there after removal" >&2; exit 1; fi
done
echo "removal check out"
'

if [ "$mode" = server ] || [ "$mode" = packages ]; then
  server_container=(docker run --rm --add-host=meta.futo.cloud:127.0.0.1 -v "$dir:/packages:ro")
  for image in \
    debian:12@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75 \
    ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f \
    debian:trixie-slim; do
    "${server_container[@]}" "$image" bash -c "
      set -eu
      export DEBIAN_FRONTEND=noninteractive
      apt-get update -qq
      apt-get install -y -qq --no-install-recommends /packages/futo-backups-cli_*_$deb_arch.deb > /dev/null
      if ldconfig -p | grep libicu; then exit 1; fi
      apt-get install -y -qq --no-install-recommends /packages/futo-backups-helper_*_$deb_arch.deb > /dev/null
      $server_checks"
  done
  for image in almalinux:9 fedora:latest; do
    "${server_container[@]}" "$image" bash -c "
      set -eu
      dnf install -y -q --setopt=install_weak_deps=False /packages/futo-backups-cli-*.$rpm_arch.rpm
      if ldconfig -p | grep libicu; then exit 1; fi
      dnf install -y -q --disablerepo=futo-backups --setopt=install_weak_deps=False /packages/futo-backups-helper-*.$rpm_arch.rpm
      $server_checks
      if [ -f /etc/fedora-release ]; then
        dnf install -y -q --disablerepo=futo-backups --setopt=install_weak_deps=False libselinux-utils selinux-policy-targeted
        $selinux_check
      fi"
  done
  if [ "$deb_arch" = amd64 ]; then
    "${server_container[@]}" archlinux:latest bash -c "
      set -eu
      pacman -Sy --noconfirm --quiet
      pacman -U --noconfirm /packages/futo-backups-{cli,helper}-*-x86_64.pkg.tar.zst > /dev/null
      $server_checks"
  fi
  if [ "$mode" = server ]; then exit 0; fi
fi

if [ "$mode" = packages ]; then
  desktop=(docker run --rm -v "$dir:/packages:ro")
  if [ -n "${3:-}" ]; then
    previous=$(cd "$3" && pwd)
    desktop+=(-v "$previous:/previous:ro")
  fi
  "${desktop[@]}" debian:trixie-slim bash -c "
    set -eu
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends /packages/futo-backups-cli_*_$deb_arch.deb > /dev/null
    $cli_checks
    apt-get install -y -qq --no-install-recommends /packages/futo-backups_*_$deb_arch.deb > /dev/null
    ldconfig -p | grep -F libicuuc.so. || { echo 'the deb installed without ICU' >&2; exit 1; }
    apt-get install -y -qq --no-install-recommends xvfb xauth dbus > /dev/null
    $startup
    apt-get purge -y -qq futo-backups > /dev/null
    $cli_checks"
  "${desktop[@]}" ubuntu:24.04 bash -c "
    set -eu
    apt-get update -qq
    export DEBIAN_FRONTEND=noninteractive
    if [ -d /previous ]; then
      apt-get install -y -qq --no-install-recommends /previous/futo-backups_*_$deb_arch.deb > /dev/null
      dpkg-query -S /usr/lib/futo-backups/restic | grep -F 'futo-backups: '
    fi
    apt-get install -y -qq xvfb xauth dbus desktop-file-utils appstream zstd \
      /packages/futo-backups{,-cli,-helper}_*_$deb_arch.deb > /dev/null
    $checks
    for package in /packages/futo-backups-helper-*-$rpm_arch.pkg.tar.zst; do
      info=\$(tar --zstd -xOf \"\$package\" .PKGINFO)
      version=\$(sed -n 's/^pkgver = //p' <<< \"\$info\")
      grep -qxF \"depend = futo-backups-cli>=\${version%-*}\" <<< \"\$info\" ||
        { echo \"\$package must require at least futo-backups-cli \${version%-*}\" >&2; exit 1; }
    done
    $validate
    $activation
    added=false
    if [ -s /usr/share/futo-backups/repository/futo-backups.asc ]; then
      for file in /etc/apt/keyrings/futo-backups.asc /etc/apt/sources.list.d/futo-backups.sources; do
        test -s \$file || { echo \"the deb did not add \$file\" >&2; exit 1; }
      done
      added=true
      echo 'the deb added the repository'
    fi
    install -d -m 0700 /var/lib/futo-backups/service/private
    touch /var/lib/futo-backups/service/private/secrets.json
    apt-get purge -y -qq futo-backups-helper futo-backups futo-backups-cli > /dev/null
    test -f /var/lib/futo-backups/service/private/secrets.json
    for file in /etc/apt/keyrings/futo-backups.asc /etc/apt/sources.list.d/futo-backups.sources; do
      if [ -e \$file ]; then echo \"\$file is still there after purge\" >&2; exit 1; fi
    done
    $gone
    if [ \$added = true ]; then
      apt-get install -y -qq --no-install-recommends /packages/futo-backups-cli_*_$deb_arch.deb > /dev/null
      printf 'Architectures: $deb_arch\n' >> /etc/apt/sources.list.d/futo-backups.sources
      apt-get purge -y -qq futo-backups-cli > /dev/null
      for file in /etc/apt/keyrings/futo-backups.asc /etc/apt/sources.list.d/futo-backups.sources; do
        test -s \$file || { echo \"purge removed \$file, which the edited futo-backups.sources still needs\" >&2; exit 1; }
      done
      echo 'purge kept the edited repository source and its key'
    fi"
  "${desktop[@]}" fedora:latest bash -c "
    set -eu
    if [ -d /previous ]; then
      dnf install -y -q --setopt=install_weak_deps=False /previous/futo-backups-[0-9]*.$rpm_arch.rpm
      test \"\$(rpm -qf --qf '%{NAME}' /usr/lib/futo-backups/restic)\" = futo-backups
    fi
    skip=()
    if [ -e /etc/yum.repos.d/futo-backups.repo ]; then skip=(--disablerepo='futo-backups*'); fi
    dnf install -y -q \"\${skip[@]}\" xorg-x11-server-Xvfb xauth dbus-daemon dbus-tools desktop-file-utils appstream \
      /packages/futo-backups-[0-9]*.$rpm_arch.rpm /packages/futo-backups-{cli,helper}-*.$rpm_arch.rpm
    $checks
    $validate
    $activation
    dnf remove -y -q futo-backups
    $cli_checks
    dnf remove -y -q futo-backups-helper futo-backups-cli
    $gone"
  if [ "$deb_arch" = amd64 ]; then
    "${desktop[@]}" archlinux:latest bash -c "
      set -eu
      pacman -Sy --noconfirm --needed --quiet gtk4 libadwaita librsvg polkit xorg-server-xvfb xorg-xauth dbus desktop-file-utils appstream > /dev/null
      if [ -d /previous ]; then
        pacman -U --noconfirm /previous/futo-backups-[0-9]*-x86_64.pkg.tar.zst > /dev/null
        test \"\$(pacman -Qqo /usr/lib/futo-backups/restic)\" = futo-backups
      fi
      pacman -U --noconfirm /packages/futo-backups-[0-9]*-x86_64.pkg.tar.zst /packages/futo-backups-{cli,helper}-*-x86_64.pkg.tar.zst > /dev/null
      $checks
      $validate
      $activation
      pacman -R --noconfirm futo-backups-helper futo-backups futo-backups-cli > /dev/null
      $gone"
  fi
  exit 0
fi

if [ "$mode" != repository ]; then
  echo "$usage" >&2
  exit 2
fi

network=futo-backups-smoke-$$
server=$network-server
altered_server=$network-altered
served=$(mktemp -d)
trap 'docker rm -f "$server" "$altered_server" > /dev/null 2>&1 || true; docker network rm "$network" > /dev/null 2>&1 || true; rm -rf "$served"' EXIT
sed 's#https://packages.futo.cloud#http://packages:8000#' "$dir/rpm/mirrorlist" > "$served/mirrorlist"
generation=$(sed -n 's#^.*/rpm/\(g/[^/]*\)/$#\1#p' "$dir/rpm/mirrorlist")
if [ -z "$generation" ]; then
  echo "rpm/mirrorlist names no rpm/g/<generation>/" >&2
  exit 1
fi
altered=$served/altered
mkdir "$altered"
sed 's#https://packages.futo.cloud#http://altered:8000#' "$dir/rpm/mirrorlist" > "$altered/mirrorlist"
alter() {
  sed "$1" "$dir/$2" > "$altered/$3"
  if cmp -s "$dir/$2" "$altered/$3"; then
    echo "could not alter $2" >&2
    exit 1
  fi
}
alter 's/^Description: .*/&, altered/' apt/dists/stable/InRelease InRelease
alter 's/^Description: .*/&, altered/' apt/dists/stable/Release Release
alter 's#<revision>#&1#' rpm/repodata/repomd.xml repomd.xml
alter 's#<revision>#&1#' "rpm/$generation/repodata/repomd.xml" generation-repomd.xml
docker network create "$network" > /dev/null
docker run -d --rm --name "$server" --network "$network" --network-alias packages -v "$dir:/srv:ro" \
  -v "$served/mirrorlist:/srv/rpm/mirrorlist:ro" -w /srv python:3-alpine python -m http.server 8000 > /dev/null
docker run -d --rm --name "$altered_server" --network "$network" --network-alias altered -v "$dir:/srv:ro" \
  -v "$altered/mirrorlist:/srv/rpm/mirrorlist:ro" \
  -v "$altered/InRelease:/srv/apt/dists/stable/InRelease:ro" -v "$altered/Release:/srv/apt/dists/stable/Release:ro" \
  -v "$altered/repomd.xml:/srv/rpm/repodata/repomd.xml:ro" \
  -v "$altered/generation-repomd.xml:/srv/rpm/$generation/repodata/repomd.xml:ro" \
  -w /srv python:3-alpine python -m http.server 8000 > /dev/null

docker run --rm --network "$network" ubuntu:24.04 bash -c "
  set -eu
  apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl ca-certificates xvfb xauth dbus > /dev/null
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL http://packages:8000/futo-backups.asc -o /etc/apt/keyrings/futo-backups.asc
  curl -fsSL http://packages:8000/apt/futo-backups.sources -o /tmp/futo-backups.sources
  sed 's#https://packages.futo.cloud#http://altered:8000#' /tmp/futo-backups.sources > /etc/apt/sources.list.d/futo-backups.sources
  apt-get update > /tmp/altered.log 2>&1 || true
  if ! grep -q BADSIG /tmp/altered.log || apt-cache show futo-backups > /dev/null 2>&1; then
    cat /tmp/altered.log >&2
    echo 'apt did not reject the altered InRelease and Release' >&2
    exit 1
  fi
  echo 'apt rejected the altered InRelease and Release'
  sed 's#https://packages.futo.cloud#http://packages:8000#' /tmp/futo-backups.sources > /etc/apt/sources.list.d/futo-backups.sources
  apt-get update -qq 2>&1 | tee /tmp/update.log
  if grep -qiE 'not signed|NO_PUBKEY|BADSIG|insecure|weak' /tmp/update.log; then echo 'apt did not accept the repository signature' >&2; exit 1; fi
  export DEBIAN_FRONTEND=noninteractive
  apt-get install -y -qq --no-install-recommends futo-backups-cli futo-backups-helper > /dev/null
  $cli_checks
  $helper_checks
  apt-get install -y -qq futo-backups > /dev/null
  $checks
  echo 'apt installed all three packages from the signed repository'
  if [ -s /usr/share/futo-backups/repository/futo-backups.asc ]; then
    source=/etc/apt/sources.list.d/futo-backups.sources
    key=/etc/apt/keyrings/futo-backups.asc
    rm \"\$source\" \"\$key\"
    dpkg-reconfigure -f noninteractive futo-backups-cli
    test -s \"\$source\" && test -s \"\$key\" || { echo 'the deb did not add its source and key' >&2; exit 1; }
    sed -i 's#https://packages.futo.cloud#http://packages:8000#' \"\$source\"
    printf 'Architectures: $deb_arch\n' >> \"\$source\"
    DEBIAN_FRONTEND=noninteractive apt-get purge -y -qq futo-backups-helper futo-backups futo-backups-cli > /dev/null
    test -s \"\$source\" && test -s \"\$key\" || { echo 'purge did not keep the edited source and key' >&2; exit 1; }
    mkdir /tmp/edited-lists
    if ! apt-get --error-on=any -o Dir::Etc::sourcelist=\"\$source\" -o Dir::Etc::sourceparts=- \
        -o Dir::State::lists=/tmp/edited-lists update > /tmp/edited-update.log 2>&1 ||
      ! apt-cache -o Dir::State::lists=/tmp/edited-lists show futo-backups > /dev/null 2>&1; then
      cat /tmp/edited-update.log >&2
      echo 'apt cannot fetch authenticated package metadata with the edited source and key that purge kept' >&2
      exit 1
    fi
    echo 'apt fetched authenticated package metadata with the edited source and key that purge kept'
  fi"

docker run --rm --network "$network" fedora:latest bash -c "
  set -eu
  curl -fsSL http://packages:8000/rpm/futo-backups.repo -o /tmp/futo-backups.repo
  sed -e 's#https://packages.futo.cloud#http://altered:8000#' -e '/^baseurl=/d' /tmp/futo-backups.repo > /etc/yum.repos.d/futo-backups.repo
  if dnf makecache -y --repo futo-backups --setopt=futo-backups.skip_if_unavailable=0 > /tmp/altered.log 2>&1 ||
    ! grep -qiE 'bad (gpg|pgp) signature' /tmp/altered.log; then
    cat /tmp/altered.log >&2
    echo 'dnf did not reject the altered repomd.xml' >&2
    exit 1
  fi
  echo 'dnf rejected the altered repomd.xml its mirrorlist names'
  dnf clean all > /dev/null
  sed -e 's#https://packages.futo.cloud#http://packages:8000#' -e '/^baseurl=/d' /tmp/futo-backups.repo > /etc/yum.repos.d/futo-backups.repo
  dnf install -y -q --setopt=install_weak_deps=False futo-backups-cli futo-backups-helper
  $cli_checks
  $helper_checks
  dnf install -y -q xorg-x11-server-Xvfb xauth dbus-daemon libselinux-utils selinux-policy-targeted futo-backups
  for package in futo-backups-cli futo-backups futo-backups-helper; do
    rpm -q --qf '%{NAME} %{RSAHEADER:pgpsig}\n' \$package | grep -q 'Key ID' || { echo \"\$package is not signed\" >&2; exit 1; }
  done
  $checks
  $selinux_check
  echo 'dnf installed all three packages from the signed repository through its mirrorlist'"

docker run --rm --network "$network" opensuse/tumbleweed bash -c "
  set -eu
  zypper --non-interactive --quiet install --no-recommends curl xvfb-run xauth dbus-1-daemon > /dev/null
  curl -fsSL http://packages:8000/rpm/futo-backups.repo -o /tmp/published.repo
  sed 's#https://packages.futo.cloud#http://altered:8000#' /tmp/published.repo > /tmp/futo-backups.repo
  zypper --non-interactive --quiet addrepo /tmp/futo-backups.repo
  if zypper --non-interactive --gpg-auto-import-keys refresh futo-backups > /tmp/altered.log 2>&1 ||
    ! grep -qi 'signature verification failed' /tmp/altered.log; then
    cat /tmp/altered.log >&2
    echo 'zypper did not reject the altered repomd.xml' >&2
    exit 1
  fi
  echo 'zypper rejected the altered repomd.xml'
  zypper --non-interactive --quiet removerepo futo-backups
  sed 's#https://packages.futo.cloud#http://packages:8000#' /tmp/published.repo > /tmp/futo-backups.repo
  zypper --non-interactive --quiet addrepo /tmp/futo-backups.repo
  zypper --non-interactive --quiet --gpg-auto-import-keys refresh futo-backups
  zypper --non-interactive --quiet install --no-recommends futo-backups-cli futo-backups-helper
  $cli_checks
  $helper_checks
  zypper --non-interactive --quiet install --no-recommends futo-backups
  for package in futo-backups-cli futo-backups futo-backups-helper; do
    rpm -q --qf '%{NAME} %{RSAHEADER:pgpsig}\n' \$package | grep -q 'Key ID' || { echo \"\$package is not signed\" >&2; exit 1; }
  done
  $checks
  echo 'zypper installed all three packages from the signed repository'"

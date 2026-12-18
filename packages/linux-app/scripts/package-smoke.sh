#!/usr/bin/env bash
set -euo pipefail

usage="usage: package-smoke.sh packages <packages dir> | repository <repository dir>"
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
checks='
set -eu
test -x /usr/lib/futo-backups/futo-backups
test "$(readlink -f /usr/bin/futo-backups)" = /usr/lib/futo-backups/futo-backups
test -x /usr/lib/futo-backups/Helpers/restic-proxy
/usr/lib/futo-backups/restic version
helper=/usr/libexec/futo-backups/futo-backups-helper
if command -v dpkg-query > /dev/null; then
  packaged=$(dpkg-query -W -f="\${Version}" futo-backups-helper)
elif command -v pacman > /dev/null; then
  helper=/usr/lib/futo-backups/futo-backups-helper
  packaged=$(pacman -Q futo-backups-helper | cut -d" " -f2)
else
  packaged=$(rpm -q --qf "%{VERSION}" futo-backups-helper)
fi
packaged=${packaged%-*}
test -x "$helper" || { echo "missing executable $helper" >&2; exit 1; }
reported=$("$helper" --version)
test "$reported" = "futo-backups-helper $packaged" || { echo "the helper reports \"$reported\", not its package version $packaged" >&2; exit 1; }
if command -v dpkg-query > /dev/null; then
  dpkg-query -W -f="\${Depends}\n" futo-backups-helper | tr "," "\n" | sed "s/^ *//; s/ *$//" |
    grep -xF "futo-backups (>= $packaged)" ||
    { echo "the deb helper must require at least futo-backups $packaged" >&2; exit 1; }
elif command -v rpm > /dev/null; then
  rpm -q --requires futo-backups-helper | grep -xF "futo-backups >= $packaged" ||
    { echo "the rpm helper must require at least futo-backups $packaged" >&2; exit 1; }
fi
helper_notices=/usr/lib/futo-backups/futo-backups-helper.THIRD-PARTY-NOTICES.txt
test -s "$helper_notices" || { echo "missing $helper_notices" >&2; exit 1; }
grep -qxF "Rust standard library" "$helper_notices"
grep -q "^https://crates.io/crates/" "$helper_notices"
grep -q "^SPDX: " "$helper_notices"
for file in /usr/share/applications/org.futo.Backups.desktop /usr/share/metainfo/org.futo.Backups.metainfo.xml \
  /usr/share/dbus-1/services/org.futo.Backups.service /usr/share/icons/hicolor/scalable/apps/org.futo.Backups.svg \
  /usr/share/icons/hicolor/symbolic/apps/org.futo.Backups-symbolic.svg /usr/lib/futo-backups/THIRD-PARTY-NOTICES.txt \
  /usr/lib/systemd/system/futo-backups-helper.service /usr/lib/systemd/system/futo-backups-helper-cleanup.service \
  /usr/share/dbus-1/system-services/org.futo.Backups.Helper1.service /usr/share/dbus-1/system.d/org.futo.Backups.Helper1.conf \
  /usr/share/polkit-1/actions/org.futo.backups.policy; do
  test -s "$file" || { echo "missing $file" >&2; exit 1; }
done
grep -qxF "ExecStart=$helper" /usr/lib/systemd/system/futo-backups-helper.service
grep -qxF "ExecStart=$helper --cleanup" /usr/lib/systemd/system/futo-backups-helper-cleanup.service
grep -qxF "Exec=$helper" /usr/share/dbus-1/system-services/org.futo.Backups.Helper1.service
service_binary=$(sed -n "s/^Exec=\([^ ]*\).*/\1/p" /usr/share/dbus-1/services/org.futo.Backups.service)
test -x "$service_binary" || { echo "the D-Bus service starts $service_binary, which is not installed" >&2; exit 1; }
echo "installed files check out"
'"$startup"
selinux_check='
context=$(matchpathcon -n -f /etc/selinux/targeted/contexts/files/file_contexts "$helper")
case "$context" in
  *:bin_t:*) echo "$helper defaults to $context" ;;
  *) echo "$helper defaults to $context, expected bin_t" >&2; exit 1 ;;
esac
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
for path in /usr/lib/futo-backups /usr/bin/futo-backups /usr/share/applications/org.futo.Backups.desktop \
  /usr/share/dbus-1/services/org.futo.Backups.service /usr/lib/systemd/system/futo-backups-helper.service \
  "$helper" "$helper_notices"; do
  if [ -e "$path" ] || [ -L "$path" ]; then echo "$path is still there after removal" >&2; exit 1; fi
done
echo "removal check out"
'

if [ "$mode" = packages ]; then
  docker run --rm -v "$dir:/packages:ro" debian:trixie-slim bash -c "
    set -eu
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends /packages/futo-backups_*_$deb_arch.deb > /dev/null
    ldconfig -p | grep -F libicuuc.so. || { echo 'the deb installed without ICU' >&2; exit 1; }
    apt-get install -y -qq --no-install-recommends xvfb xauth dbus > /dev/null
    $startup"
  docker run --rm -v "$dir:/packages:ro" ubuntu:24.04 bash -c "
    set -eu
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb xauth dbus desktop-file-utils appstream zstd \
      /packages/futo-backups_*_$deb_arch.deb /packages/futo-backups-helper_*_$deb_arch.deb > /dev/null
    $checks
    for package in /packages/futo-backups-helper-*-$rpm_arch.pkg.tar.zst; do
      info=\$(tar --zstd -xOf \"\$package\" .PKGINFO)
      version=\$(sed -n 's/^pkgver = //p' <<< \"\$info\")
      grep -qxF \"depend = futo-backups>=\${version%-*}\" <<< \"\$info\" ||
        { echo \"\$package must require at least futo-backups \${version%-*}\" >&2; exit 1; }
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
    DEBIAN_FRONTEND=noninteractive apt-get purge -y -qq futo-backups-helper futo-backups > /dev/null
    for file in /etc/apt/keyrings/futo-backups.asc /etc/apt/sources.list.d/futo-backups.sources; do
      if [ -e \$file ]; then echo \"\$file is still there after purge\" >&2; exit 1; fi
    done
    $gone
    if [ \$added = true ]; then
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq /packages/futo-backups_*_$deb_arch.deb > /dev/null
      printf 'Architectures: $deb_arch\n' >> /etc/apt/sources.list.d/futo-backups.sources
      DEBIAN_FRONTEND=noninteractive apt-get purge -y -qq futo-backups > /dev/null
      for file in /etc/apt/keyrings/futo-backups.asc /etc/apt/sources.list.d/futo-backups.sources; do
        test -s \$file || { echo \"purge removed \$file, which the edited futo-backups.sources still needs\" >&2; exit 1; }
      done
      echo 'purge kept the edited repository source and its key'
    fi"
  docker run --rm -v "$dir:/packages:ro" fedora:latest bash -c "
    set -eu
    dnf install -y -q xorg-x11-server-Xvfb xauth dbus-daemon dbus-tools desktop-file-utils appstream \
      libselinux-utils selinux-policy-targeted \
      /packages/futo-backups-[0-9]*.$rpm_arch.rpm /packages/futo-backups-helper-*.$rpm_arch.rpm
    $checks
    $selinux_check
    $validate
    $activation
    dnf remove -y -q futo-backups-helper futo-backups
    $gone"
  if [ "$deb_arch" = amd64 ]; then
    docker run --rm -v "$dir:/packages:ro" archlinux:latest bash -c "
      set -eu
      pacman -Sy --noconfirm --needed --quiet gtk4 libadwaita librsvg polkit xorg-server-xvfb xorg-xauth dbus desktop-file-utils appstream > /dev/null
      pacman -U --noconfirm /packages/futo-backups-[0-9]*-x86_64.pkg.tar.zst /packages/futo-backups-helper-*-x86_64.pkg.tar.zst > /dev/null
      $checks
      $validate
      $activation
      pacman -R --noconfirm futo-backups-helper futo-backups > /dev/null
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
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq futo-backups futo-backups-helper > /dev/null
  $checks
  echo 'apt installed both packages from the signed repository'
  if [ -s /usr/share/futo-backups/repository/futo-backups.asc ]; then
    source=/etc/apt/sources.list.d/futo-backups.sources
    key=/etc/apt/keyrings/futo-backups.asc
    rm \"\$source\" \"\$key\"
    dpkg-reconfigure -f noninteractive futo-backups
    test -s \"\$source\" && test -s \"\$key\" || { echo 'the deb did not add its source and key' >&2; exit 1; }
    sed -i 's#https://packages.futo.cloud#http://packages:8000#' \"\$source\"
    printf 'Architectures: $deb_arch\n' >> \"\$source\"
    DEBIAN_FRONTEND=noninteractive apt-get purge -y -qq futo-backups-helper futo-backups > /dev/null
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
  dnf install -y -q xorg-x11-server-Xvfb xauth dbus-daemon libselinux-utils selinux-policy-targeted futo-backups futo-backups-helper
  for package in futo-backups futo-backups-helper; do
    rpm -q --qf '%{NAME} %{RSAHEADER:pgpsig}\n' \$package | grep -q 'Key ID' || { echo \"\$package is not signed\" >&2; exit 1; }
  done
  $checks
  $selinux_check
  echo 'dnf installed both packages from the signed repository through its mirrorlist'"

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
  zypper --non-interactive --quiet install --no-recommends futo-backups futo-backups-helper
  for package in futo-backups futo-backups-helper; do
    rpm -q --qf '%{NAME} %{RSAHEADER:pgpsig}\n' \$package | grep -q 'Key ID' || { echo \"\$package is not signed\" >&2; exit 1; }
  done
  $checks
  echo 'zypper installed both packages from the signed repository'"

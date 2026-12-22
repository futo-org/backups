#!/bin/bash
set -euo pipefail
umask 077
base=$(cd "$(dirname "$0")/.." && pwd -P)
cli=$(realpath "${1:?Pass the published Linux futo-backups-cli executable}")
mac=${2:?Pass the SSH alias of a Mac with Xcode and iOS 26.5}
out=${3:?Pass a new evidence directory}
mkdir "$out"
out=$(cd "$out" && pwd -P)
work=$(ssh "$mac" 'mktemp -d /tmp/futo-iphone.XXXXXXXX')
[[ $work =~ ^/tmp/futo-iphone\.[[:alnum:]]{8}$ ]]
cleanup() {
    ssh "$mac" "cd '$work' || exit 1
        if test -s device; then
            id=\$(cat device)
            xcrun simctl shutdown \"\$id\" 2>/dev/null || true
            xcrun simctl delete \"\$id\" || exit 1
        fi
        cd /tmp && rm -rf '$work'"
}
trap cleanup EXIT
scp "$base"/simulator/{Probe.swift,prepare.sh,journal.sh} "$mac:$work/"
ssh "$mac" "set -eu
    cd '$work'
    bash prepare.sh
    xcrun simctl create FUTO-Backup-Probe com.apple.CoreSimulator.SimDeviceType.iPhone-17 com.apple.CoreSimulator.SimRuntime.iOS-26-5 > device
    xcrun simctl bootstatus \"\$(cat device)\" -b >boot.log
    bash journal.sh seed"
scp -r "$mac:$work"/{samples,one.png,two.png,one.txt,two.txt} "$out/"
"$base/tests/run.sh" "$cli" "$out/samples" "$out/recovered" 2>&1 | tee "$out/simulator.log"
scp -r "$out/recovered" "$mac:$work/"
ssh "$mac" "cd '$work' && bash journal.sh replay"
scp "$mac:$work"/{recovered.png,recovered.txt} "$out/"
cmp "$out/one.txt" "$out/recovered.txt"
for file in notes.sqlite track.bin; do
    cmp "$out/samples/one/$file" "$out/recovered/$file"
done
echo 'PASS the freshly installed simulator app loaded revision one and its original attachment'

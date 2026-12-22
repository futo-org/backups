#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
device=$(cat device)
app=org.futo.backuptest.journal
sim() { xcrun simctl "$1" "$device" "${@:2}"; }
data() { sim get_app_container "$app" data; }
wait_loaded() {
    for i in {1..60}; do
        if [[ -s $1/tmp/loaded.txt ]]; then
            sleep 1
            cat "$1/tmp/loaded.txt"
            return
        fi
        sleep 0.5
    done
    echo "Journal failed to load" >&2
    exit 1
}
case "$1" in
    seed)
        mkdir samples
        sim install Probe.app
        for rev in one two; do
            sim terminate "$app" 2>/dev/null || true
            folder=$(data)
            rm -f "$folder/tmp/loaded.txt"
            sim launch "$app" "seed-$rev"
            wait_loaded "$folder" > "$rev.txt"
            sim io screenshot "$rev.png"
            sim terminate "$app"
            mkdir "samples/$rev"
            cp "$folder/Documents/"{notes.sqlite,track.bin} "samples/$rev/"
        done
        awk '
            NF != 2 || $1 != NR || length($2) != 64 || $2 ~ /[^0-9a-f]/ { exit 1 }
            NR == 1 { digest = $2 }
            NR == 2 && $2 != digest { exit 1 }
            END { if (NR != 2 || FNR != 1) exit 1 }
        ' one.txt two.txt || { echo "Expected journal revisions 1 and 2 with the same attachment" >&2; exit 1; }
        cat one.txt two.txt
        ;;
    replay)
        test -f recovered/notes.sqlite && test -f recovered/track.bin
        sim uninstall "$app"
        sim install Probe.app
        folder=$(data)
        test ! -e "$folder/Documents/notes.sqlite"
        cp recovered/{notes.sqlite,track.bin} "$folder/Documents/"
        sim launch "$app"
        wait_loaded "$folder" > recovered.txt
        diff -u one.txt recovered.txt
        sim io screenshot recovered.png
        cat recovered.txt
        ;;
    *) exit 2;;
esac

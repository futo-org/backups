#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
mkdir -p Probe.app
cat > Probe.app/Info.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>org.futo.backuptest.journal</string>
<key>CFBundleExecutable</key><string>Probe</string>
<key>CFBundleName</key><string>Field Notes</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>MinimumOSVersion</key><string>17.0</string>
<key>UILaunchScreen</key><dict/>
</dict></plist>
PLIST
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
xcrun --sdk iphonesimulator swiftc -parse-as-library -target "$(uname -m)-apple-ios17.0-simulator" -sdk "$sdk" Probe.swift -o Probe.app/Probe
codesign -s - --force Probe.app

# AGENTS.md — packages/linux-app

Native Linux client for FUTO Backups (alpha): a GTK4 + libadwaita app, written in C# with the GirCore bindings, that
signs in with the device flow and backs up chosen folders with the bundled FUTO restic through the bundled
restic-proxy, on a schedule. It builds on the shared engine in `packages/desktop-core` and mirrors
`packages/macos-app` and `packages/windows-app`.

## Zero comments

Never write code comments or doc comments. Names carry the meaning. The only exception is a non-obvious *why* a
reader would otherwise miss; these are rare. Re-read your diff and delete every comment before committing.

## Tooling

- Run everything from `packages/linux-app` through mise: `mise run lin:build` builds the app, `lin:test` runs the
  Linux unit tests, `lin:check` does both, `lin:run` starts the app and `lin:format` fixes formatting. mise pins the
  .NET SDK.
- The .NET analyzers run at the Recommended level with warnings as errors, and formatting follows the .NET defaults
  in `.editorconfig` (kept the same as `packages/desktop-core`'s), so the build fails on either.
- .NET 11, GirCore (GTK 4, libadwaita), Native AOT for linux-x64 and linux-arm64. The app runs against the
  distribution's own GTK and libadwaita: build for what Ubuntu 24.04 ships (GTK 4.14, libadwaita 1.5) and check
  `Adw.Functions.GetMinorVersion()` before calling anything newer.
- Tests: xUnit v3 on Microsoft.Testing.Platform (`global.json`).

## Layout

```
src/FutoBackups.Linux/            GTK app (thin; logic stays in packages/desktop-core)
src/FutoBackups.Linux.Platform/   Linux services with no GTK dependency: XDG paths, keyring, logind, UPower,
                                  NetworkManager, USB devices, autostart; fully unit-tested
tests/FutoBackups.Linux.Tests/
data/icons/                       symbolic icons the icon themes don't ship, found through the icon theme search path
```

## Rules

- Follow the GNOME Human Interface Guidelines and the system's look: libadwaita widgets and style classes, no custom
  colours or fonts. Colours that must be drawn come from the theme's named colours (`@accent_color`,
  `@success_color`, `@warning_color`, `@error_color`), never from constants, so user and distribution themes apply.
- Interface text lives in `packages/desktop-core/src/FutoBackups.Core/Strings/Text.resx` and matches the other apps
  word for word, with only platform nouns changed.
- Icons are freedesktop symbolic icon names, named once and bound by meaning; Core says what an icon means
  (`StatusIcon`), never which icon draws it. Bundle an icon only when the Adwaita theme lacks it.
- Keyboard access everywhere, with accessible labels on every control. No emoji or text glyphs as icons.
- Inject time, sleep, D-Bus connections, file locations and process launchers; tests never touch the real session
  bus, system bus or keyring.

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
- `mise run lin:package [amd64|arm64] [version]` builds the deb, rpm and Arch packages of the CLI, app and
  snapshot helper into `build/packages/` with nfpm, which mise pins. Its first step, `lin:publish [amd64|arm64]
  [version]`, is the Native AOT build with the helpers and notices in `build/publish/linux-<x64|arm64>/`, which
  `lin:shots` runs. `scripts/package-smoke.sh` installs the packages in containers. The README's Packages and Releases sections describe the release workflow, its secrets and the bucket.

## Layout

```
src/FutoBackups.Linux/            GTK app (thin; logic stays in packages/desktop-core)
src/FutoBackups.Linux.Platform/   Linux services with no GTK dependency: XDG paths, keyring, logind, UPower,
                                  NetworkManager, USB devices, autostart; fully unit-tested
  Resources/                      the GResource: style.css and the symbolic icons the icon themes don't ship
tests/FutoBackups.Linux.Tests/
data/                             CLI systemd unit, desktop entry, D-Bus activation service, AppStream metainfo and icons
                                  (hicolor), which the packages install
packaging/                        nfpm configs, service and deb scripts, repository files and AUR PKGBUILD templates
scripts/                          headless screenshot, AT-SPI and tray harness, and the Ubuntu 24.04 check (README)
scripts/package*.sh               publish, package, sign the repositories, upload, smoke test, AUR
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
- Pages, widgets and dialogs are plain classes that own their widget tree; the only GObject subclass is `RowObject`.
  Every view-model subscription goes through a `Bindings` bag, every row and label shows plain text (`Rows`,
  `Markup.Plain`), icons come from `LinuxIcons`, and any API newer than GTK 4.14 or libadwaita 1.5 sits behind
  `Versions`.
- Check UI changes with `scripts/screenshots.sh` on this system and `scripts/u2404-check.sh` (README).
- Package names, file names, the repository URLs and the key path are what the setup guide in `packages/docs` tells
  people to type; change them together.
- Release jobs never restore a cache. Build the GUI on Ubuntu 24.04 and the CLI and helper in AlmaLinux 9 for
  glibc 2.34. `mise run lin:cli-compat` runs the headless tests, builds both and checks them on all three baseline
  distributions. Use `REQUIRE_GLIBC_BASELINE=1` with `lin:package` to package the checked CLI and helper.
- The repositories' public key goes in `packaging/repository/futo-backups.asc`. Secret keys, even throwaway test keys,
  never get committed.

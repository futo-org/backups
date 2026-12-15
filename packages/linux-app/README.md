# FUTO Backups for Linux

Native Linux client for FUTO Backups (alpha), built with GTK4 and libadwaita so it follows the system's look. It
builds on the shared engine in [`packages/desktop-core`](../desktop-core).

## Run it

```sh
mise run lin:build
mise run lin:run
mise run lin:check     # build and run the Linux unit tests
```

It needs GTK 4.14 and libadwaita 1.5 or newer at runtime (Ubuntu 24.04, Debian 13, Fedora 42 and later). The build
also needs `glib-compile-resources`. `--mock` runs it against the shared mock engine and account, without signing in.

## Screenshots and checks

`scripts/screenshots.sh <out-dir> [scenario-file…]` runs each scenario (default: everything in `scripts/scenarios`) against
`futo-backups --mock` in its own headless sway session (`dbus-run-session`, `GSK_RENDERER=cairo`, fresh `HOME`, XDG
directories and `TMPDIR`), and fails when the app logs a GTK critical or warning. `mise run lin:shots <out-dir>` does the
same with the Native AOT build from `mise run lin:publish`. Set `SCRATCH` to a short directory: Wayland socket paths must
stay under 108 characters. `scripts/screenshots.sh --check-log <log>` runs only the log check: it prints the first line
that would fail a scenario and exits non-zero when there is none. `mise run lin:shots-test`, part of `lin:check`, tests it.

A scenario is one line, `name | settings | steps`:

- settings: `size=wide|narrow|min` (1100×760, 400×760 or 360×760), `scheme=light|dark`, `contrast=high`, `icons=<theme>` (set in both
  `settings.ini` and GSettings, which GTK on Wayland prefers), `text=<scale>` (the text size, as `gtk-xft-dpi`),
  `accent=<colour>`, `animations=off` (in both `settings.ini` and GSettings), `state=home` (`XDG_STATE_HOME` at its default under
  `HOME`, `~/.local/state`, instead of a folder beside it), `tray=yes` (a stand-in StatusNotifierWatcher), `files=yes` (a stand-in `org.freedesktop.FileManager1` that
  writes each request to `$FILE_MANAGER_CALLS`), `helper=<version>` (a stand-in disk snapshot helper on the session bus, answering
  `Probe` from fixtures by folder name through the real D-Bus adapter and writing each call to `$HELPER_CALLS`), `args=<arguments>`, `scale=<n>` (the output scale, with
  the resolution multiplied so the window keeps its size), or any `VAR=value` (`FUTO_BACKUPS_MOCK_LAUNCH=hold` keeps the app
  on its launch screen until `state start`, and `FUTO_BACKUPS_MOCK_LAUNCH=crash` makes its start fail before the window is shown). A comma runs the scenario once per value.
- steps, separated by `;`: `goto|flow|dialog|state|scroll|folders|settings|snapshots <value>` (the `debug-*` actions `--mock` adds; `snapshots helper:missing|outdated|unsupported|ready`, `mounts:on|off` and `setting:on|off` swap the probe fixtures that stand in for the disk snapshot helper), `action <name>`,
  `wait <seconds>`, `shot <name>`, `press <accessible name>`, `absent <accessible name>` (fails while a visible control
  has that name), `atspi <name>` (dump the accessibility tree; fails on an unnamed control), `contrast <name>` (measure every secondary text
  label on screen against its background, from the pixels that change when those labels are hidden, into `checks-<variant>.txt`;
  fails below WCAG AA's 4.5:1), `listen <file>` (write every
  accessibility announcement from then on to a file), `key <wtype arguments>` (set `WTYPE` to a wtype binary that is not on `PATH`; each run of wtype ends with the keyboard leaving the window, which makes GTK read a spin button's typed text, so type into a spin and press the key that closes its popover in one step), `hold <seconds>` (keep a
  keyboard on the headless seat in the background, so the window is active, with its focus ring and caret, for that long), `tray dump|click <id>`, `launch <arguments>` (a second instance),
  `solo <arguments>` (a second instance with no session bus), `windows <count>`, `processes <count>` (the app's processes in this
  session), `alive yes|no`, `close`, `signal <name>`, `exits <status>` (wait for the app to quit by itself) and `exec <shell command>` (its output goes to
  `checks-<variant>.txt`). `@OUT@` and `@VARIANT@` in a step stand for the output directory and the variant name.

`scripts/u2404-check.sh <out-dir> [scenario-file…]` runs the same scenarios in `ubuntu:24.04`, against libadwaita 1.5 and
GTK 4.14 with the Yaru icons (Breeze for `icons=breeze`), after publishing with Native AOT there. It mounts `DOTNET_ROOT` and `NUGET_PACKAGES` read-only,
and reuses the helpers and third-party notices that `mise run lin:publish` built here, since the container has neither
mise nor Go.

## Where it keeps things

| What | Where |
|---|---|
| Settings | `$XDG_CONFIG_HOME/futo-backups/` (`~/.config/futo-backups/`) |
| The lock that keeps a second copy of the app from starting for the same user | `$XDG_CONFIG_HOME/futo-backups/instance.lock` |
| restic cache | `$XDG_CACHE_HOME/futo-backups/` (`~/.cache/futo-backups/`) |
| Sign-in and recovery key | the desktop keyring (Secret Service: GNOME Keyring, KWallet, KeePassXC); without one, `$XDG_STATE_HOME/futo-backups/secrets.json`, readable only by you |
| Names of keyring items a failed move into the keyring may have left; the next start with a working keyring deletes them | `$XDG_STATE_HOME/futo-backups/keyring-leftovers.json` |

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

## Back up an iPhone or iPad

Install your distribution’s `usbmuxd` package and connect the unlocked device by USB. Choose **iPhone & iPad Backups**
in the desktop menu. With just the CLI package, run `futo-backups-devices open` as your logged-in user in a systemd
user session. Open the private, single-use URL it prints in a browser on that computer. Sign in through the dashboard
on a CLI-only installation. The desktop app shares its FUTO Cloud sign-in.

Opening the dashboard enables and starts `futo-backups-devices.service` for your user. It starts again at login so
schedules and pending uploads can resume without reopening the dashboard. To turn it off, run
`systemctl --user disable --now futo-backups-devices.service` while backups are idle. This is independent of the
system-wide `futo-backups.service` unit for folder backups. Run the device command without `sudo`.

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

## Headless CLI and snapshot helper

Run these from `packages/linux-app` on an amd64 or arm64 Linux machine. Each publish builds for the host architecture
and defaults to the version in the release manifest.

```sh
mise run lin:test-cli
mise run lin:publish-cli
mise run lin:cli-compat amd64 1.2.3
REQUIRE_GLIBC_BASELINE=1 mise run lin:package amd64 1.2.3
```

`lin:test-cli` runs just the CLI tests. Install `dbus-daemon` for the private bus tests. `lin:publish-cli` uses the
host's Native AOT toolchain (clang and the zlib development headers). It warns if the binaries fail the glibc 2.34
or shared library checks. The CLI uses invariant globalization and needs neither GTK nor ICU. HTTPS needs OpenSSL 3
and CA certificates, and local schedules need time zone data.

`lin:cli-compat [amd64|arm64] [version]` runs `bash scripts/cli-in-baseline.sh` with Docker. It builds in a fresh copy
of the sources under `TMPDIR`, so host build products and tool caches stay separate. The AlmaLinux 9 builder runs
the CLI tests without GTK, publishes the CLI and builds the helper with the pinned Rust toolchain. It checks ELF
dependencies and required glibc versions with `readelf`. Clean Debian 12, Ubuntu 22.04 and AlmaLinux 9 containers
then run the CLI and helper with an empty environment and no GTK or ICU.

The checked outputs use the runtime identifier (RID) `linux-x64` or `linux-arm64`.

- `build/publish-cli/<rid>/` contains `futo-backups-cli`, `Helpers/restic`, `Helpers/restic-proxy`, `LICENSE.txt` and
  `futo-backups-cli.THIRD-PARTY-NOTICES.txt`. Debug symbols go to `build/symbols-cli/<rid>/`.
- `build/publish-helper/<rid>/futo-backups-helper` is the versioned helper binary.

Run the last two commands together to reproduce the release build on Ubuntu 24.04. With `REQUIRE_GLIBC_BASELINE=1`,
packaging checks and uses the prebuilt CLI, Go tools and snapshot helper. A native CLI publish overwrites the CLI
output for that RID, so rerun `lin:cli-compat` before packaging.

## Packages

Install `futo-backups-cli` and `futo-backups-helper` for a server. For example, with the apt repository configured, run
`sudo apt install futo-backups-cli futo-backups-helper`. For the desktop, install `futo-backups`. The package manager
installs the matching CLI. When installing downloaded packages, give the package manager all the files together,
including the CLI, in one transaction. This also transfers ownership of the shared files on upgrade.

| Package | Contents | Dependencies |
|---|---|---|
| `futo-backups-cli` | `/usr/bin/futo-backups-cli`, the root service, restic and restic-proxy, the licence and repository files | OpenSSL, CA certificates and time zone data. No GTK or ICU requirement. |
| `futo-backups` | `/usr/bin/futo-backups`, desktop integration and GUI notices | The exact CLI release, GTK 4.14+, libadwaita 1.5+, ICU, librsvg and OpenSSL |
| [`futo-backups-helper`](../linux-helper) | The D-Bus snapshot helper and cleanup service | The same or newer CLI version, D-Bus and polkit |

The desktop command links into `/usr/lib/futo-backups/`. Debian and Arch install the CLI and its `Helpers/`
directory there too. RPM installs the CLI and both Go tools under `/usr/libexec/futo-backups/` so Fedora labels
the service executables `bin_t`. Symlinks in `/usr/lib/futo-backups/Helpers/` keep the tools available to the desktop
and the helper's `restic` symlink. Each executable has its own third-party notices. Removing the GUI leaves the
server usable as long as the CLI remains installed.

Installation leaves `futo-backups.service` disabled. Run `sudo futo-backups-cli setup` to configure the root service.
Package upgrades reload the unit definitions. The running daemon finishes its work and exits with status 75 when
idle so systemd can start the updated binary. Removing the CLI stops and disables the service. Even a purge keeps
`/var/lib/futo-backups/service/` because it can contain the recovery key. Use `sudo futo-backups-cli unlink` before
removing the CLI if you want to unlink the machine.

### Terminal manager

Run `sudo futo-backups-cli` in an interactive terminal to open the backup manager. The explicit commands
`tui`, `dashboard` and `status --follow` also open it. Use 1–6 for the views, Enter for actions, ? for help
and Q to quit. Setup and key verification return to the standard CLI prompts. See the
[Linux server guide](../docs/src/routes/getting-started/linux-server/+page.md#manage-backups-in-a-terminal)
for the controls and fallback behaviour.

See the [live backup view](docs/terminal-manager.png) and [settings](docs/terminal-settings.png) with sample data.

The manager uses [XenoAtom.Terminal.UI](https://github.com/XenoAtom/XenoAtom.Terminal.UI) and the same commands
and service connection as the CLI. The `lin:cli-compat` task exercises the native binary in a pseudo-terminal,
including terminal restoration and plain output.

### Build and test

```sh
bash scripts/cli-in-baseline.sh amd64 1.2.3
REQUIRE_GLIBC_BASELINE=1 mise run lin:package amd64 1.2.3
bash scripts/package-smoke.sh packages build/packages
```

`mise run lin:package [amd64|arm64] [version]` defaults to the machine's architecture and the release manifest version.
It builds all three packages locally for deb, rpm and Arch in `build/packages/`. Native AOT requires a native runner
for each architecture. Run the commands above on Ubuntu 24.04 to reproduce a release build. Use the same architecture
and version for both build steps. Packaging takes the glibc 2.34 CLI and helper from `build/publish-cli/<rid>/` and
`build/publish-helper/<rid>/` and publishes the GUI on Ubuntu. The GUI publish in `build/publish/<rid>/` stays
self-contained for screenshots. For a local build of all three on Ubuntu, use
`bash scripts/package-in-container.sh amd64 1.2.3`. That build needs Ubuntu's glibc or newer.

`bash scripts/package-smoke.sh server build/packages` runs just the server tests. They install without recommended packages on Debian 12 and 13, Ubuntu 22.04, AlmaLinux 9,
Fedora and x86-64 Arch. They check the installed binaries, file ownership, service unit and unconfigured CLI
without a session bus or display. On Fedora they check the default SELinux file contexts for the service and its tools.
The discovery host resolves to loopback during diagnostics.
The full suite also exercises the desktop, GUI removal with the CLI retained, repository bootstrap and purge.
Pass a directory with the old GUI deb, rpm and Arch package as a third argument to test upgrades. Releases use the
pre-split `linux-v1.40.0` assets.

The desktop entry, its D-Bus activation file, the AppStream metainfo and the icons are the ones in `data/`, installed into
`/usr/share/applications/`, `/usr/share/dbus-1/services/`, `/usr/share/metainfo/` and `/usr/share/icons/hicolor/`.
`lin:package` writes the release's version and date into the metainfo's `<releases/>`, and checks that the D-Bus
activation file starts `/usr/bin/futo-backups`. The distributions' own triggers refresh the icon cache and the desktop
database. `package-smoke.sh` validates the installed desktop entry and metainfo, and has a session bus start the app
through the activation file. It also installs the app and CLI on a minimal Debian 13 without recommended packages, checks
that ICU came with it, and starts it.

On its first install the CLI deb adds the apt repository and its key, the way the setup guide expects, but only when
`packaging/repository/futo-backups.asc` is committed. The CLI rpm installs the repository file into `/etc/yum.repos.d/` and
`/etc/zypp/repos.d/`. dnf reads the rpm repository through its `mirrorlist`, which names an immutable generation of the
metadata, and zypper, which ignores the mirrorlist when a `baseurl` is set, through the fixed `rpm/repodata/`.

## Releases

`.github/workflows/linux-release.yml` runs when a `v<version>` release is published, or by hand for a tag. It builds
when the Linux inputs (this package, `linux-helper`, `desktop-core`, `restic-proxy` and the restic pin) changed since the
newest `linux-v<version>` release. Each architecture builds on its own Ubuntu 24.04 runner. The same runner checks the
CLI and helper in the AlmaLinux 9 builder before packaging and runs the package installation tests in containers.
Then, in the `linux-release` environment, the workflow:

1. signs the rpms, writes `SHA256SUMS` and its signature `SHA256SUMS.asc`, and builds the apt and rpm repositories with
   `scripts/package-repository.sh`. `InRelease`, `Release.gpg`, `repomd.xml.asc` and `SHA256SUMS.asc` are signed with
   SHA-512, and the indexes carry no MD5 or SHA-1 sums.
2. publishes the packages, `SHA256SUMS` and `SHA256SUMS.asc` as the `linux-v<version>` release.
3. uploads the repositories to the R2 bucket served at `https://packages.futo.cloud` with `scripts/package-upload.sh`,
   unless a newer `linux-v` release exists. Packages, the rpm metadata generation, the hashed rpm metadata and apt's
   by-hash indexes upload first, never replacing a file with different bytes, with an immutable cache header.
   `InRelease`, zypper's `repomd.xml` and `repomd.xml.asc` (checked as a pair after the upload) and then the rpm
   `mirrorlist` go last, with `no-cache`.
4. keeps the PKGBUILDs of `futo-backups-cli-bin`, `futo-backups-bin` and `futo-backups-helper-bin` as the `linux-aur`
   artifact. Push them to the AUR yourself, with a `.SRCINFO` from `makepkg --printsrcinfo`.

The release contains 18 packages across the two architectures. Repair accepts the original 12-package set for
pre-split releases. The repositories list only the newest version. Run the workflow again for the newest release,
or use "Re-run failed jobs" on a run whose upload failed, to republish them from its packages: it checks them against the release's signed
`SHA256SUMS` and signs nothing new, so a release published without the signing key cannot be republished. A run stops
when it finds a `linux-v<version>` draft, which a run interrupted while it created the release leaves behind: check it,
delete it, and run again.

| Name | Kind | What |
|---|---|---|
| `LINUX_PACKAGES_SIGNING_KEY` | secret | the armored OpenPGP secret key, without a passphrase, whose public key is `packaging/repository/futo-backups.asc` |
| `LINUX_PACKAGES_R2_ACCESS_KEY_ID`, `LINUX_PACKAGES_R2_SECRET_ACCESS_KEY` | secret | an R2 API token with Object Read & Write on the bucket |
| `LINUX_PACKAGES_R2_BUCKET` | variable | the bucket behind `packages.futo.cloud` |
| `CLOUDFLARE_ACCOUNT_ID` | variable | the Cloudflare account that owns the bucket |
| `RELEASE_BOT_APP_ID`, `RELEASE_BOT_APP_KEY` | secret | the release bot, as for the other apps |

Without the signing key the rpms stay unsigned and the repositories are left unchanged. Without the R2 values the
repositories are built but not uploaded. The run shows a notice for each step it skips.

The bucket holds `futo-backups.asc`, `apt/` (`dists/stable/`, `pool/main/` and `futo-backups.sources`) and `rpm/` (the
rpms, `repodata/` for zypper, `g/<generation>/repodata/` for dnf, `mirrorlist` and `futo-backups.repo`). A generation is
named after its `repomd.xml` and signature and points at the rpms in `rpm/` with `../../`. Never delete the rpms. Old
generations, a few hundred KB each, can be deleted once they are a few days old. To test the scripts without R2, sign
with a throwaway key, point `PACKAGE_UPLOAD_REMOTE` at a local folder, and run `scripts/package-smoke.sh repository
<repository dir>`, which serves the repositories to Ubuntu, Fedora and openSUSE containers and installs from them, after
checking that apt, dnf and zypper refuse a copy whose `InRelease`, `Release` and `repomd.xml` were altered without
signing them again. `package-repository.sh` only replaces a repository dir it built itself.

To make the signing key:

```sh
export GNUPGHOME=$(mktemp -d)
gpg --batch --passphrase '' --quick-generate-key 'FUTO Backups packages <support@futo.tech>' rsa4096 sign never
gpg --armor --export > packaging/repository/futo-backups.asc
gpg --armor --export-secret-keys   # store this as LINUX_PACKAGES_SIGNING_KEY
gpg --fingerprint                  # put this fingerprint in the Linux setup guide
```

The release fails when `LINUX_PACKAGES_SIGNING_KEY` is not the key in `packaging/repository/futo-backups.asc`, or when
its signatures do not verify with that file, which the deb installs and the bucket serves. To rotate to a new signing
subkey, first release with the new public subkey in the committed `futo-backups.asc` while `LINUX_PACKAGES_SIGNING_KEY`
still holds only the old secret subkey, and only after that release put the new secret subkey in
`LINUX_PACKAGES_SIGNING_KEY`. apt clients that skipped that release, or that added the key by hand, need the new
`futo-backups.asc` before they can update again.

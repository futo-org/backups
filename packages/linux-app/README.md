# FUTO Backups for Linux

Native Linux client for FUTO Backups (alpha), built with GTK4 and libadwaita so it follows the system's look. It
builds on the shared engine in [`packages/desktop-core`](../desktop-core).

## Run it

```sh
mise run lin:build
mise run lin:run
mise run lin:check     # build and run the Linux unit tests
```

It needs GTK 4.14 and libadwaita 1.5 or newer at runtime (Ubuntu 24.04, Debian 13, Fedora 42 and later).

## Where it keeps things

| What | Where |
|---|---|
| Settings | `$XDG_CONFIG_HOME/futo-backups/` (`~/.config/futo-backups/`) |
| restic cache | `$XDG_CACHE_HOME/futo-backups/` (`~/.cache/futo-backups/`) |
| Sign-in and recovery key | the desktop keyring (Secret Service: GNOME Keyring, KWallet, KeePassXC); without one, `$XDG_STATE_HOME/futo-backups/secrets.json`, readable only by you |

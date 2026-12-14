# FUTO Backups desktop core

The .NET engine the FUTO Backups desktop apps share: backup, restore and key orchestration, app state and flows,
the restic wrapper and the yucca-api client. [`packages/windows-app`](../windows-app) builds on it.

```sh
mise run core:test     # unit tests; the restic integration tests need the helpers Helpers.targets builds
mise run core:format
mise run core:api      # regenerate the yucca-api client after a contract change
```

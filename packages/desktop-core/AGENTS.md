# AGENTS.md — packages/desktop-core

The .NET engine shared by the FUTO Backups desktop apps: backup, restore, key rotation and deletion orchestration,
app state and flows (AppModel), the view models every front end binds to, the restic wrapper and the yucca-api client.
`packages/windows-app` builds its WinUI front end on it. It mirrors `packages/macos-app`'s BackupsCore. Besides FUTO
Backups it backs up straight to the user's own S3-compatible bucket, alongside FUTO Backups or without signing in; each
run backs up to every place that is on, one after another (FUTO Backups first by default) or at the same time.

## Zero comments

Never write code comments or doc comments. Names carry the meaning. The only exception is a non-obvious *why* a
reader would otherwise miss; these are rare. Re-read your diff and delete every comment before committing.

## Tooling

- Run everything from `packages/desktop-core` through mise: `mise run core:test` runs the unit tests,
  `core:format` fixes formatting and `core:api` regenerates the yucca-api client. mise pins the .NET SDK; building the
  tests builds restic and restic-proxy for the system the build runs on first (`Helpers.targets`).
- The .NET analyzers run at the Recommended level with warnings as errors, and formatting follows the .NET
  defaults in `.editorconfig`, so the build fails on either. `mise run core:format` fixes what it can. A rule is turned
  off only in `.editorconfig`, with the reason beside it. Keep `.editorconfig` the same as `packages/windows-app`'s.
- Tests: xUnit v3 on Microsoft.Testing.Platform (`global.json`). `ResticIntegrationTests` run against the real
  restic from `build/helpers` and skip when it has not been built. Every test passes on Windows and Linux; CI runs
  them on both.
- `S3CompatibilityTests` run the S3 storage against real servers listed in `S3_COMPAT_TARGETS` and skip without it.
  `mise run core:test:s3-compat` runs them against a local VersityGW over http and over https with a throwaway
  self-signed certificate (a target with `"insecureTls": true`) and a local RustFS over http, both native binaries
  pinned in `mise.toml`, or against the SDK's servers: start
  `packages/yucca-sdk/orchestration-api/test/s3-compat/compose.yml`, run its `bootstrap-garage`, and set
  `S3_COMPAT_TARGETS` to its `targets.json`.

## Layout

```
src/FutoBackups.Core/          library, all logic, fully unit-tested, no UI
  Api/                         the account and repository calls the app makes, over the generated client
  Restic/                      how the app calls restic, restic-proxy over a pipe or socket pair, snapshot listings, warnings
  S3/                          SigV4 client for backing up to the user's own S3-compatible bucket
  Util/                        display formatting, and restic's exclude matching for checks outside a backup run
  State/                       config, the secret store seam, keys, schedule, retention, exclusions, run history
  Engine/                      backup, restore, key rotation, deletion and reset orchestration
  Status/                      the status summary every surface shows
  Models/                      AppModel: app state and flows, the port of the macOS AppModel
  Strings/Text.resx            every interface string, in the Windows wording
  Strings/Text.Linux.resx      the strings whose Linux wording differs (this computer, the keyring, the Trash…)
  DesktopPlatform.cs           what differs between desktop platforms: connection type, paths, default exclusions, helpers
src/FutoBackups.Presentation/  view models every front end binds to, the services they ask the front end for, and --mock
src/FutoBackups.ResticWrapper/ builders for the restic commands the app runs, the process runner, restic's JSON output, path styles
src/FutoBackups.YuccaApi/      yucca-api client generated from the OpenAPI spec (mise run core:api), server discovery, device sign-in polling
src/FutoBackups.UpdateSigning/ update feed signatures
tests/FutoBackups.Core.Tests/
Helpers.targets                builds restic (root restic:install task) and restic-proxy for this system before each build
DesktopPlatform.props          the DesktopPlatform build property and the per-platform obj/ and bin/ folders
PlatformText.targets           merges Strings/Text.<DesktopPlatform>.resx over Text.resx before Core embeds it
```

## Rules

- `YuccaApiClient.g.cs` is generated: never edit it. After a yucca-api contract change, run `mise run core:api` (after
  `mise //packages/yucca-api:sync-openapi`) and commit the result. `FutoBackups.YuccaApi/Templates/` overrides three
  NSwag templates so the client is AOT-safe: it reads and writes JSON only through the source-generated
  `YuccaJsonContext`, and the generated file lists every request and response type on that context. When upgrading
  NSwag, copy those templates afresh from the new version and reapply the changes.
- Interface text matches the macOS app word for word, with only platform nouns changed and British spelling.
- Core and Presentation build once per desktop platform, chosen by the `DesktopPlatform` MSBuild property (default
  `Windows`; `packages/linux-app/Directory.Build.targets` passes `DesktopPlatform=Linux` to Core and Presentation,
  including the references the SDK adds transitively, and drops it from the Linux app's other references). When
  `Strings/Text.<platform>.resx` exists, its values replace the matching `Text.resx` values in that build, so call sites
  keep using `Text`. Override only keys `Text.resx` defines (the build fails otherwise), keep the same `{0}`
  placeholders, and give every string that names a Windows thing, or means something only Windows does, a Linux wording
  in `Text.Linux.resx`. `PlatformTextTests` checks these rules and the text the Linux build of Core embeds. In a
  non-Windows build, Core's and Presentation's references to the other projects drop the property (Core's directly,
  `DesktopPlatform.props` for transitive ones), so ResticWrapper and YuccaApi build once and never race on one folder. A
  string only the Linux app shows goes into the shared `Text.resx` with the comment `Linux`; Windows leaves it unused.
- No UI framework types here. Front ends reach the platform through `IPlatform` and the other interfaces Core defines,
  and give view models the Presentation services (`IDialogs`, `IPickers`, `IClipboard`, `IBrowser`, `IFileReveal`,
  `IUpdater`, `IAppShell`, `IKeyPrinter`, `IKeyFiles`) through their constructors.
- A front end that can read folders from disk snapshots sets `EngineEnvironment.DiskSnapshots` (`IDiskSnapshotBackups`,
  `Engine/DiskSnapshots.cs`). With `AppConfig.UsesDiskSnapshots` on, the engine probes first, tags the snapshot
  `disk-snapshot` or `disk-snapshot-partial`, runs restic through the seam, and lists skipped mounts as warnings. Only
  `DiskSnapshotsUnavailableException` falls back to a direct run; a refused or lost run fails. Linux runs restic with
  `RESTIC_FEATURES=device-id-for-hardlinks` (`DesktopPlatform.ResticFeatures`), live or from a snapshot.
- Core, Presentation and ResticWrapper are `IsAotCompatible`: the Linux app publishes with Native AOT, so JSON goes through
  source-generated contexts and reflection only through annotated members.
- View models derive from `ModelViewModel`, which raises a change only for properties whose value changed.
- Code only one platform can run lives in that platform's app; the restic-proxy channels (`NamedPipeChannel`,
  `SocketPairChannel`) are the exception, so the launcher stays shared. What differs between platforms is a
  `DesktopPlatform` value, paths through its `PathStyle`: take it from the owner (`IPlatform.Desktop`,
  `EngineEnvironment.Platform`) or a parameter, not from `DesktopPlatform.Current`.
- Inject time, sleep, transports, process launchers and file locations; tests never hit the network or the real
  Credential Manager.

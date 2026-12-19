# FUTO Backups for Windows

Native Windows client for FUTO Backups (alpha). It backs up chosen folders to FUTO Cloud on a schedule, encrypted on
the PC with a recovery key that never leaves it.

## Run it

```sh
mise run win:build
mise run win:mock      # the app against simulated services, no account needed
mise run win:check     # build, and run the shared engine tests in packages/desktop-core
```

The engine, the restic wrapper and the yucca-api client live in [`packages/desktop-core`](../desktop-core).

Debug builds show a server picker on the welcome screen. Choose Local Dev to use a local stack on
`http://localhost:3020/api/meta`. With the mock OIDC provider, approve a device code with
`http://localhost:8092/api/form/device?user_code=<code>&sub=<name>`.

To point a build at other helper binaries, set `FUTO_BACKUPS_RESTIC` and `FUTO_BACKUPS_RESTIC_PROXY`.

## Where it keeps things

| What | Where |
|---|---|
| Settings | `%APPDATA%\FUTO Backups\config.json` |
| Sign-in and recovery key | Credential Manager, `FUTO Backups/…` |
| restic cache | `%LOCALAPPDATA%\FUTO Backups\Cache` |

Unlink This PC in Settings removes all three.

## Updates

Releases are [Velopack](https://velopack.io) packages. `Setup.exe` installs into `%LOCALAPPDATA%\FUTOBackups`, and the
installed app checks once a day for a newer version, after the user agrees during setup (Settings can turn it off).
The app reads `releases.win-<arch>.json` from the rolling `windows-feed` release, then downloads the package from
`windows-v<version>`, whose SHA-256 the feed pins. A downloaded update installs the next time the app starts, or
straight away from Check Now when no backup is running.

Releases sign their feeds with `mise run win:sign-feeds`, and apps built with `packaging/update-public-key.txt` refuse
a feed whose `.sig` does not verify. Release builds fail without that file. `mise run win:update-key <path>` created the
key pair once; the private key is in Infisical (project yucca, environment global, folder `/ci`) as
`WINDOWS_UPDATE_PRIVATE_KEY`.

The key is a post-quantum hybrid, ML-DSA-65 (FIPS 204, via BouncyCastle, which works on every supported Windows) with
ECDSA P-384, laid out like the IETF composite `MLDSA65-ECDSA-P384-SHA512`: both signatures must verify, so the feed
stays safe while either scheme holds. The public key is the ML-DSA-65 public key followed by the uncompressed P-384
point, the private key the 32-byte ML-DSA-65 seed followed by the P-384 scalar, and a signature the ML-DSA-65
signature followed by the DER ECDSA signature, each base64. The feed pins every package's SHA-256, so signing the feed
covers the packages.

## Code signing

`mise run win:release <version> package` always code signs, with Jsign and a key in AWS KMS. It needs `aws`, `java` and
these values, which releases read from the `windows-release` environment:

- `WINDOWS_CODE_SIGNING__AWS_REGION`
- `WINDOWS_CODE_SIGNING__KMS_KEY_ALIAS`
- `WINDOWS_CODE_SIGNING__CERTIFICATE_CHAIN`, the PEM text of the chain
- `WINDOWS_CODE_SIGNING__TIMESTAMP_URL`

It also needs an AWS session in `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`. Releases get one
by assuming `WINDOWS_CODE_SIGNING__AWS_GITHUB_ROLE_ARN` through GitHub OIDC.

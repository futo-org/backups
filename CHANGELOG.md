# Changelog

## [1.48.0](https://github.com/futo-org/backups/compare/v1.47.0...v1.48.0) (2026-12-21)


### Features

* **billing:** issue storage credits directly and through Discord offers ([#712](https://github.com/futo-org/backups/issues/712)) ([df1d048](https://github.com/futo-org/backups/commit/df1d0489bf4854706373b43773f8dc3e2ba95de9))

## [1.47.0](https://github.com/futo-org/backups/compare/v1.46.0...v1.47.0) (2026-12-21)


### Features

* **billing:** measure free storage used by each offer ([#711](https://github.com/futo-org/backups/issues/711)) ([fd08d97](https://github.com/futo-org/backups/commit/fd08d9743db74c071ae9d081c17e1aa2787818d7))
* **linux app:** manage backups in a full-screen terminal interface ([#716](https://github.com/futo-org/backups/issues/716)) ([f4d6888](https://github.com/futo-org/backups/commit/f4d688863500613e4c75f064410feb9894216198))
* **orchestration-ui:** show FUTO Cloud pricing and free S3 storage when choosing Immich backup storage ([#723](https://github.com/futo-org/backups/issues/723)) ([f7837c7](https://github.com/futo-org/backups/commit/f7837c7e1b44caf146b7e5ee0b97b6c878714679))
* **yucca-api:** rotate and rename API tokens ([#709](https://github.com/futo-org/backups/issues/709)) ([d8e1f0d](https://github.com/futo-org/backups/commit/d8e1f0d1d256ab7d0d79e8720c631fa4f0375d8f))


### Bug Fixes

* **linux app:** retry only the invalid answer during CLI setup ([#718](https://github.com/futo-org/backups/issues/718)) ([55b5953](https://github.com/futo-org/backups/commit/55b5953696c7578b4a7e80df34c1b3d4deb6df21))
* **web:** share one svelte-i18n-lingui instance with the sdk ([#722](https://github.com/futo-org/backups/issues/722)) ([1e443fb](https://github.com/futo-org/backups/commit/1e443fbace244b5b11edbefc794074e22f376c18))

## [1.46.0](https://github.com/futo-org/backups/compare/v1.45.0...v1.46.0) (2026-12-20)


### Features

* **billing:** group discord storage offers and safely edit their terms ([#706](https://github.com/futo-org/backups/issues/706)) ([753af94](https://github.com/futo-org/backups/commit/753af947aed6c86d3ee99405e8c463852682fe89))
* **web:** collapse header account actions into avatar menu ([#705](https://github.com/futo-org/backups/issues/705)) ([c7787dd](https://github.com/futo-org/backups/commit/c7787ddbd6addc13675f852bc1328d26a42c3ea7))

## [1.45.0](https://github.com/futo-org/backups/compare/v1.44.0...v1.45.0) (2026-12-20)


### Features

* **yucca-api:** personal API tokens with scopes, expiry and caching ([#702](https://github.com/futo-org/backups/issues/702)) ([890559d](https://github.com/futo-org/backups/commit/890559dbff665271b840683d541d0da1b243073d))

## [1.44.0](https://github.com/futo-org/backups/compare/v1.43.0...v1.44.0) (2026-12-20)


### Features

* **billing:** grant individual storage allowances with three subscription options ([#685](https://github.com/futo-org/backups/issues/685)) ([fbf5144](https://github.com/futo-org/backups/commit/fbf514450996a497906a83bc33aa2c89af952c17))
* **billing:** let Discord supporters claim storage offers ([#691](https://github.com/futo-org/backups/issues/691)) ([dccb180](https://github.com/futo-org/backups/commit/dccb18003b6c84ddae141350124113d243ee864c))
* **billing:** let staff choose a message for individual storage grants ([#687](https://github.com/futo-org/backups/issues/687)) ([740b35e](https://github.com/futo-org/backups/commit/740b35ec097a84e8343a5e544d8a95af270d2120))
* **billing:** report actual storage for paying subscribers by currency ([#688](https://github.com/futo-org/backups/issues/688)) ([22bfad0](https://github.com/futo-org/backups/commit/22bfad00d1497eeb1bce97887552d940c9f47b13))


### Documentation

* install Linux packages from GitHub releases only until the package repositories are live ([#689](https://github.com/futo-org/backups/issues/689)) ([8243a16](https://github.com/futo-org/backups/commit/8243a1648270b549ea5c538a909850562fe3e338))


### Tests

* **linux:** isolate the socket disconnect test from scheduled backups ([#686](https://github.com/futo-org/backups/issues/686)) ([fb51f76](https://github.com/futo-org/backups/commit/fb51f76b9381251dbbf2f4ae11c8199c940e8782))

## [1.43.0](https://github.com/futo-org/backups/compare/v1.42.1...v1.43.0) (2026-12-19)


### Features

* **admin-web:** billing dashboard ([#679](https://github.com/futo-org/backups/issues/679)) ([1c53731](https://github.com/futo-org/backups/commit/1c53731c203e72319edcb6a9cdecb3bb644dfc13))
* **api:** export billing gauges from the metrics worker ([#680](https://github.com/futo-org/backups/issues/680)) ([69dc429](https://github.com/futo-org/backups/commit/69dc429a31bda1b30efdabbbd08efa88075df510))
* **web:** add security.txt and hall of fame ([#684](https://github.com/futo-org/backups/issues/684)) ([05b9f8e](https://github.com/futo-org/backups/commit/05b9f8eb86614a94feaf9a20f9848c6024f9f52c))


### Bug Fixes

* **api:** count paid billing statements by payment time in gauges ([#681](https://github.com/futo-org/backups/issues/681)) ([5d48bc6](https://github.com/futo-org/backups/commit/5d48bc6647c3e52c5a3e22f596965ab47b9c24a1))
* **billing:** charge a carried balance after three billing periods even when under the minimum charge ([#677](https://github.com/futo-org/backups/issues/677)) ([beed2a3](https://github.com/futo-org/backups/commit/beed2a3ddcb9d5c5903cb9f94a763901caa56faa))
* **orchestration-api:** handle every fire-and-forget promise and forbid void-discarding them ([#683](https://github.com/futo-org/backups/issues/683)) ([8163bd8](https://github.com/futo-org/backups/commit/8163bd8739c0eef79c94b1fa36f8ca24a3094607))
* **orchestration-api:** log failed job dispatch instead of crashing the process ([#682](https://github.com/futo-org/backups/issues/682)) ([1bcdd42](https://github.com/futo-org/backups/commit/1bcdd4252f7ab2a3c3b8fe0d07ebd57e229d27b9))
* **orchestration-ui:** say a scheduled backup "starts between" its window ([#613](https://github.com/futo-org/backups/issues/613)) ([4e6da85](https://github.com/futo-org/backups/commit/4e6da85bae5114e09b3e990a333c2e4898ea7649))
* **web:** show the real last backup time in the delete confirmation ([#617](https://github.com/futo-org/backups/issues/617)) ([fef3d0f](https://github.com/futo-org/backups/commit/fef3d0feba032b643a5ee8e9cd1cde78e866845b))

## [1.42.1](https://github.com/futo-org/backups/compare/v1.42.0...v1.42.1) (2026-12-19)


### Bug Fixes

* **web:** render prices and dates on the landing and pricing pages in production ([#663](https://github.com/futo-org/backups/issues/663)) ([c54f12b](https://github.com/futo-org/backups/commit/c54f12bdcc715fe95adbbe23708475eb63f367f0))

## [1.42.0](https://github.com/futo-org/backups/compare/v1.41.0...v1.42.0) (2026-12-19)


### Features

* **linux app:** add the futo-backups-cli executable ([#648](https://github.com/futo-org/backups/issues/648)) ([e74f41b](https://github.com/futo-org/backups/commit/e74f41bf4a5d5f4e91d8be3b253f83068f534d70))
* **linux app:** back up and restore from the cli ([5ddd108](https://github.com/futo-org/backups/commit/5ddd108c6abb4e33ae557111a5c3bf8d8d5154ab))
* **linux app:** back up and restore from the CLI ([#654](https://github.com/futo-org/backups/issues/654)) ([5ddd108](https://github.com/futo-org/backups/commit/5ddd108c6abb4e33ae557111a5c3bf8d8d5154ab))
* **linux app:** collect diagnostic reports for support ([#650](https://github.com/futo-org/backups/issues/650)) ([7984a43](https://github.com/futo-org/backups/commit/7984a4395c22f97141d768e87470d5704e27251b))
* **linux app:** manage and reconnect server backups ([#656](https://github.com/futo-org/backups/issues/656)) ([c019abd](https://github.com/futo-org/backups/commit/c019abd0c00c0f2bd3b7d330d1411d084b393da3))
* **linux app:** run several named backups from the cli ([65e5716](https://github.com/futo-org/backups/commit/65e571697caaa80b0da16a64d95a322a5fad3909))
* **linux app:** run several named backups from the CLI ([#655](https://github.com/futo-org/backups/issues/655)) ([65e5716](https://github.com/futo-org/backups/commit/65e571697caaa80b0da16a64d95a322a5fad3909))
* **linux app:** schedule server backups and control them from the CLI ([#657](https://github.com/futo-org/backups/issues/657)) ([60baefc](https://github.com/futo-org/backups/commit/60baefc1eacbf184de7b3c01820c518110180262))
* **linux app:** set up and sign in from the cli ([7a890e0](https://github.com/futo-org/backups/commit/7a890e07f1269e77d8bde508ef7bcfa7b7d93f21))
* **linux app:** set up and sign in from the CLI ([#653](https://github.com/futo-org/backups/issues/653)) ([7a890e0](https://github.com/futo-org/backups/commit/7a890e07f1269e77d8bde508ef7bcfa7b7d93f21))
* **linux app:** ship the headless cli as its own package ([fa3d8d6](https://github.com/futo-org/backups/commit/fa3d8d6aac312f3116eb0a99255fc7dbbdfd7225))
* **linux app:** ship the headless CLI as its own package ([#659](https://github.com/futo-org/backups/issues/659)) ([fa3d8d6](https://github.com/futo-org/backups/commit/fa3d8d6aac312f3116eb0a99255fc7dbbdfd7225))
* **linux app:** tell users once when disk snapshots are unavailable ([#649](https://github.com/futo-org/backups/issues/649)) ([da9353d](https://github.com/futo-org/backups/commit/da9353d3720364ce21e0ea04f4b5ba898bd8c7e6))
* **linux helper:** accept backups from root callers ([#652](https://github.com/futo-org/backups/issues/652)) ([62d84e8](https://github.com/futo-org/backups/commit/62d84e848a9e245d16b33ee4fd767fdb693b388d))
* **web:** list sessions and sign them out ([#626](https://github.com/futo-org/backups/issues/626)) ([4a65e9f](https://github.com/futo-org/backups/commit/4a65e9f82005832436b247450994a604c3e77743))
* **web:** public landing page and /pricing with the price calculator, backed by a cached public pricing endpoint ([#661](https://github.com/futo-org/backups/issues/661)) ([310eca4](https://github.com/futo-org/backups/commit/310eca47db34d64a6beaf0d317e8a5205bd2e94b))
* **web:** redesign the landing and pricing pages in simple English ([#662](https://github.com/futo-org/backups/issues/662)) ([7408598](https://github.com/futo-org/backups/commit/7408598d55c9eb3aa6b1a8c2d96b26568c77565f))


### Bug Fixes

* **desktop core:** expire only the session a failed request used ([#647](https://github.com/futo-org/backups/issues/647)) ([3c1ad39](https://github.com/futo-org/backups/commit/3c1ad397c72702b4b08f8ce840979db6b3ee8b6d))
* **desktop core:** forget a sign-in only while it is the stored token ([#643](https://github.com/futo-org/backups/issues/643)) ([74cc65d](https://github.com/futo-org/backups/commit/74cc65d0cb1671f2b22084d9dd96249c7ff45349))
* **desktop core:** report each repository's schedule separately ([#642](https://github.com/futo-org/backups/issues/642)) ([c2f1eef](https://github.com/futo-org/backups/commit/c2f1eef38c3ebe79661486ffa8ac9f314f581b29))
* **desktop core:** say why a retention preset could not be saved ([#632](https://github.com/futo-org/backups/issues/632)) ([5187f4c](https://github.com/futo-org/backups/commit/5187f4c00d733737afe940b83132622a2bfccb39))
* **linux app:** keep a confirmed retention preset ([#631](https://github.com/futo-org/backups/issues/631)) ([8f71659](https://github.com/futo-org/backups/commit/8f716593d15802ab51a8961a92ab5ba0b746c5a1))
* **linux helper:** install the helper under /usr/libexec so selinux runs it unconfined ([2097e9a](https://github.com/futo-org/backups/commit/2097e9a5ffcedbb8633a5b1ddb4f536a62c8bf05))
* **linux helper:** install under /usr/libexec on deb and rpm ([#630](https://github.com/futo-org/backups/issues/630)) ([2097e9a](https://github.com/futo-org/backups/commit/2097e9a5ffcedbb8633a5b1ddb4f536a62c8bf05))
* **linux helper:** pass folders to the helper over a private socket ([#635](https://github.com/futo-org/backups/issues/635)) ([41bc60a](https://github.com/futo-org/backups/commit/41bc60a1420cee15547c2b369dd222c835f7b23a))
* **linux helper:** reap only each job's own processes ([#651](https://github.com/futo-org/backups/issues/651)) ([9ea389e](https://github.com/futo-org/backups/commit/9ea389ea5d64606f875a17d06c70ac6ef66aecd9))
* **linux helper:** track snapshot identity and retry failed cleanup ([#645](https://github.com/futo-org/backups/issues/645)) ([bd2dcc4](https://github.com/futo-org/backups/commit/bd2dcc468258895f940fc4e00c11e1df77e56bfd))
* **orchestration-ui:** format billing storage used with the shared byte formatter ([#624](https://github.com/futo-org/backups/issues/624)) ([cfdd7a4](https://github.com/futo-org/backups/commit/cfdd7a4bc6dad1b761eaa2a7766137e8e5501127))
* **orchestration:** let Immich unlink the FUTO Backups account, optionally deleting the backups ([#637](https://github.com/futo-org/backups/issues/637)) ([e2281e3](https://github.com/futo-org/backups/commit/e2281e34bc7d717a24ea40210b7926a737ab43f7))
* **yucca-api:** drop the provider label the cluster overwrites from billing gauges ([#628](https://github.com/futo-org/backups/issues/628)) ([4d87887](https://github.com/futo-org/backups/commit/4d87887f95e282631669497424ba7a880ed237b1))


### Code Refactoring

* **linux app:** compose the engine from iplatform in the platform project ([#640](https://github.com/futo-org/backups/issues/640)) ([422ba2c](https://github.com/futo-org/backups/commit/422ba2ccee1b0262bce03f54ea43e6b2ce788417))
* **linux app:** move gtk-free platform helpers into the platform project ([c42f97b](https://github.com/futo-org/backups/commit/c42f97bf2d9f114a78e81920b22773d0529a8069))
* **linux app:** share GTK-free platform helpers with the CLI ([#638](https://github.com/futo-org/backups/issues/638)) ([c42f97b](https://github.com/futo-org/backups/commit/c42f97bf2d9f114a78e81920b22773d0529a8069))
* **linux app:** share the published executable targets ([#641](https://github.com/futo-org/backups/issues/641)) ([2b0577a](https://github.com/futo-org/backups/commit/2b0577ac3df748baaaa448b909f3cbe832a559a4))
* **linux app:** split the machine core out of linux platform ([#639](https://github.com/futo-org/backups/issues/639)) ([1b68370](https://github.com/futo-org/backups/commit/1b6837006626683e47121ca4b5d4adc90b414c4d))


### Documentation

* set up a Linux server with futo-backups-cli ([#660](https://github.com/futo-org/backups/issues/660)) ([00aa716](https://github.com/futo-org/backups/commit/00aa7168bb246eb4b1716b0a3028a02edc492b94))


### Continuous Integration

* **linux app:** target glibc 2.34 for the cli and helper ([a3f8535](https://github.com/futo-org/backups/commit/a3f8535b8699628f493d4d4cd6682ee45ff517a8))
* **linux app:** target glibc 2.34 for the CLI and helper ([#658](https://github.com/futo-org/backups/issues/658)) ([a3f8535](https://github.com/futo-org/backups/commit/a3f8535b8699628f493d4d4cd6682ee45ff517a8))

## [1.41.0](https://github.com/futo-org/backups/compare/v1.40.0...v1.41.0) (2026-12-18)


### Features

* **yucca-api:** export billing subscriptions and expected monthly revenue gauges ([#625](https://github.com/futo-org/backups/issues/625)) ([68decb4](https://github.com/futo-org/backups/commit/68decb4d733a93e1151f1aae26d46eab225051cc))


### Bug Fixes

* **web:** ask for Immich v4 or later and suggest IMMICH_VERSION=v4 ([#612](https://github.com/futo-org/backups/issues/612)) ([94f9a5a](https://github.com/futo-org/backups/commit/94f9a5af725d36bf5627bd7c8d04990ffef348a3))

## [1.40.0](https://github.com/futo-org/backups/compare/v1.39.1...v1.40.0) (2026-12-17)


### Features

* **desktop core:** back up from disk snapshots ([#521](https://github.com/futo-org/backups/issues/521)) ([31dfdc2](https://github.com/futo-org/backups/commit/31dfdc2df20b960dd5c5589fdd1b07939947a306))
* **desktop core:** list clean-up and waiting runs in history ([#555](https://github.com/futo-org/backups/issues/555)) ([e7d2eee](https://github.com/futo-org/backups/commit/e7d2eee170ea454a160e68055d6ca9bd584f222d))
* **desktop core:** per-platform interface text ([#512](https://github.com/futo-org/backups/issues/512)) ([2e96435](https://github.com/futo-org/backups/commit/2e964350f5442a18cfedd57d87f9c1724a4b87a0))
* **desktop core:** presentation seams for the linux front end ([#519](https://github.com/futo-org/backups/issues/519)) ([90911b0](https://github.com/futo-org/backups/commit/90911b02bfdc035a196ccc670a24da5fcaa480f7))
* **desktop core:** retry scheduled backups that fail before restic starts ([#558](https://github.com/futo-org/backups/issues/558)) ([7487fba](https://github.com/futo-org/backups/commit/7487fbae00c2fde671ac66ff1cf2df71a5822ca1))
* **linux app:** app shell ([#526](https://github.com/futo-org/backups/issues/526)) ([9fa7d15](https://github.com/futo-org/backups/commit/9fa7d152fccf853a6b8d45cec859dedad9f4a010))
* **linux app:** back up from disk snapshots ([#546](https://github.com/futo-org/backups/issues/546)) ([3b5f722](https://github.com/futo-org/backups/commit/3b5f722ce7de060d5632df3a21894c33a56986ba))
* **linux app:** change key, unlink and delete backup ([#545](https://github.com/futo-org/backups/issues/545)) ([6b4bf2f](https://github.com/futo-org/backups/commit/6b4bf2f6703159f0ac271e289c81275d8e4bc62f))
* **linux app:** folders ([#530](https://github.com/futo-org/backups/issues/530)) ([7f67594](https://github.com/futo-org/backups/commit/7f6759449bbfb5c9042cf08053b494272cdf1144))
* **linux app:** history ([#531](https://github.com/futo-org/backups/issues/531)) ([730f93a](https://github.com/futo-org/backups/commit/730f93a64023406014a5cab1d8b2322c6f45b88b))
* **linux app:** linux system services ([#522](https://github.com/futo-org/backups/issues/522)) ([8fdb06d](https://github.com/futo-org/backups/commit/8fdb06d8996a21b21696575277b352871387cf62))
* **linux app:** onboarding and sign-in ([#528](https://github.com/futo-org/backups/issues/528)) ([d270fd8](https://github.com/futo-org/backups/commit/d270fd8eda53184dd954492b6da2572026888b2b))
* **linux app:** overview ([#529](https://github.com/futo-org/backups/issues/529)) ([9010b7a](https://github.com/futo-org/backups/commit/9010b7a7e694f6404a2bb1f9cbe14a4494190290))
* **linux app:** scaffold the project ([#507](https://github.com/futo-org/backups/issues/507)) ([7b9ea66](https://github.com/futo-org/backups/commit/7b9ea6634e8fe4c3d6e35d5d76370ef972abefc4))
* **linux app:** settings ([#538](https://github.com/futo-org/backups/issues/538)) ([8e3a165](https://github.com/futo-org/backups/commit/8e3a165e9d0f14cb586eea373f639df5fec2a2e8))
* **linux app:** show attention, results and status announcements everywhere ([#566](https://github.com/futo-org/backups/issues/566)) ([f73aa71](https://github.com/futo-org/backups/commit/f73aa714072bd61461c6ed3669a82cf34856aeb9))
* **linux app:** snapshot helper client ([#523](https://github.com/futo-org/backups/issues/523)) ([f07262c](https://github.com/futo-org/backups/commit/f07262c05531e38b0803711c5502290bb3d85b1a))
* **linux app:** warn when the desktop does not start login items ([#567](https://github.com/futo-org/backups/issues/567)) ([0b3d496](https://github.com/futo-org/backups/commit/0b3d496f7cb0db9f4bbb04955e91cc5ef793d276))
* **linux helper:** snapshot helper ([#510](https://github.com/futo-org/backups/issues/510)) ([79d265b](https://github.com/futo-org/backups/commit/79d265b43a346e5fd8820e526bb0e7ccd6593db5))


### Bug Fixes

* **deps:** bump Node to 26.15.1 ([#615](https://github.com/futo-org/backups/issues/615)) ([d3e968e](https://github.com/futo-org/backups/commit/d3e968ef0aae1fbdf9b07dec840289e46f0964a6))
* **desktop core:** an expired session shows only the signed-out state ([#553](https://github.com/futo-org/backups/issues/553)) ([fbdacb0](https://github.com/futo-org/backups/commit/fbdacb04c036c15027f84b3b11584599cf76eb8c))
* **desktop core:** do not show a setting as saved when it could not be written ([#560](https://github.com/futo-org/backups/issues/560)) ([6cac35d](https://github.com/futo-org/backups/commit/6cac35d960803c1572e86304478fc00bb6a305c6))
* **desktop core:** failure notifications name server and local causes ([#550](https://github.com/futo-org/backups/issues/550)) ([45dabb9](https://github.com/futo-org/backups/commit/45dabb9f2c4a039633c8b68801f7a391e448ab77))
* **desktop core:** follow system time zone changes while running ([#547](https://github.com/futo-org/backups/issues/547)) ([d8aca51](https://github.com/futo-org/backups/commit/d8aca514a004a00a39e2e8f9b344e160c3dbbfef))
* **desktop core:** honour connections_math and site and cluster settings ([#559](https://github.com/futo-org/backups/issues/559)) ([479dfb7](https://github.com/futo-org/backups/commit/479dfb7c9e81df3aaf047b9e9888a64c50178b8e))
* **desktop core:** refuse a sign-in with a different account ([#552](https://github.com/futo-org/backups/issues/552)) ([92f773c](https://github.com/futo-org/backups/commit/92f773c83708dc43cee5798b797a53c67119374d))
* **desktop core:** say when a saved custom schedule never runs or runs too often ([#548](https://github.com/futo-org/backups/issues/548)) ([fae231a](https://github.com/futo-org/backups/commit/fae231a800d65ab351fb41de23250a68cb6277df))
* **desktop core:** say when the disk or quota is full ([#551](https://github.com/futo-org/backups/issues/551)) ([23e4376](https://github.com/futo-org/backups/commit/23e43765a2f3b183ea6e6d964ef047faf504644d))
* **desktop core:** say why an action is refused while something else runs ([#562](https://github.com/futo-org/backups/issues/562)) ([92db5c7](https://github.com/futo-org/backups/commit/92db5c79940b792d3f59e5ab2946ea1c03339651))
* **desktop core:** status reflects sign-out and missing recovery key ([#520](https://github.com/futo-org/backups/issues/520)) ([3504d56](https://github.com/futo-org/backups/commit/3504d56a742b617f861df4739ed8e82f6800f992))
* **desktop core:** status shows the last backup when paused or offline ([#549](https://github.com/futo-org/backups/issues/549)) ([b35cfe0](https://github.com/futo-org/backups/commit/b35cfe0da601ab0335ea0069edc26d9442b240c3))
* **desktop core:** the upload speed card follows a limit changed during a backup ([#556](https://github.com/futo-org/backups/issues/556)) ([ab6480d](https://github.com/futo-org/backups/commit/ab6480da0c9b2296c63bcb42726d9a6e6903804c))
* **desktop core:** write config and secrets off the UI thread ([#561](https://github.com/futo-org/backups/issues/561)) ([88b6bf4](https://github.com/futo-org/backups/commit/88b6bf4a2179ba345b638027e426014ef8fff933))
* **desktop core:** write-once backups keep every snapshot ([#554](https://github.com/futo-org/backups/issues/554)) ([3b82f7b](https://github.com/futo-org/backups/commit/3b82f7b9a98be7311303fd9db579143d00fd8a5b))
* keep backups from selecting nothing, links or the app's own secrets ([#563](https://github.com/futo-org/backups/issues/563)) ([2f04530](https://github.com/futo-org/backups/commit/2f045304a370c121001f9b5ada1f6986c76e79ca))
* **linux app:** let the user suspend during a backup ([#565](https://github.com/futo-org/backups/issues/565)) ([a589c8b](https://github.com/futo-org/backups/commit/a589c8b42567b6ee4ecf5bcb71956759451e4d46))
* **linux app:** one instance per user, honest quits and early startup errors ([#564](https://github.com/futo-org/backups/issues/564)) ([2552da9](https://github.com/futo-org/backups/commit/2552da9dd91fb92e25dad0ac04f2e2d058e39b39))
* **macos-app:** readable Cancel button and dark mode controls ([#614](https://github.com/futo-org/backups/issues/614)) ([465ff3e](https://github.com/futo-org/backups/commit/465ff3e4627b97ea51d9be119d9632c03f811851))
* **michael:** disable otel exemplar reservoirs ([#610](https://github.com/futo-org/backups/issues/610)) ([7123c9f](https://github.com/futo-org/backups/commit/7123c9fbe9f53d0d976a1191504df18cf74bc1f5))
* **restic-proxy:** slow uploads already in flight when a limit is set ([#557](https://github.com/futo-org/backups/issues/557)) ([4f58fd1](https://github.com/futo-org/backups/commit/4f58fd1f31aee9cdd31a1fcb2a05cc975e6b55fe))


### Code Refactoring

* **desktop core:** aot-safe yucca-api client ([#513](https://github.com/futo-org/backups/issues/513)) ([3edcb1c](https://github.com/futo-org/backups/commit/3edcb1c278a744eb7dbc7c0b69a152d68a8f1d31))
* **desktop core:** platform-neutral core ([#509](https://github.com/futo-org/backups/issues/509)) ([8158528](https://github.com/futo-org/backups/commit/815852853181844f96a20cf4bb38a74c5e011318))
* **desktop core:** shared presentation layer ([#511](https://github.com/futo-org/backups/issues/511)) ([3e639d9](https://github.com/futo-org/backups/commit/3e639d977128bff102b0de78ba82ec9016d31df4))
* move the shared .NET code to packages/desktop-core ([#501](https://github.com/futo-org/backups/issues/501)) ([42648ae](https://github.com/futo-org/backups/commit/42648ae3523e8177a2a183f1ae7132bfc75b59ea))


### Continuous Integration

* **linux app:** packages and signed repositories ([#527](https://github.com/futo-org/backups/issues/527)) ([108033a](https://github.com/futo-org/backups/commit/108033a96f3c9b887c6ddb485f5c8b9ca571b19c))

## [1.39.1](https://github.com/futo-org/backups/compare/v1.39.0...v1.39.1) (2026-12-17)


### Bug Fixes

* **macos-app:** use Brand.accent on the Add Folder tile ([#607](https://github.com/futo-org/backups/issues/607)) ([6788bf3](https://github.com/futo-org/backups/commit/6788bf369472a79c6847d148abfd6463fb676cda))
* **windows app:** list the nupkg with python since the runner has no unzip ([#606](https://github.com/futo-org/backups/issues/606)) ([83eda17](https://github.com/futo-org/backups/commit/83eda177e2506afac0da2ccecf22f960970f2c9c))

## [1.39.0](https://github.com/futo-org/backups/compare/v1.38.0...v1.39.0) (2026-12-17)


### Features

* free storage entitlements for users and email domains ([#599](https://github.com/futo-org/backups/issues/599)) ([2847223](https://github.com/futo-org/backups/commit/2847223431de80c479e89a43ad3a1339e4f2126c))
* **macos-app:** icon toolbar button and Add Folder tile on the Folders page ([#605](https://github.com/futo-org/backups/issues/605)) ([94ade0d](https://github.com/futo-org/backups/commit/94ade0db68cf28d8c61821ced0e7e26a74ee2791))
* make billing and families ga ([#603](https://github.com/futo-org/backups/issues/603)) ([10dbe41](https://github.com/futo-org/backups/commit/10dbe413e7ae67935345f3e57de1c19a37799e01))
* switch branding to the Ember logo and palette ([#604](https://github.com/futo-org/backups/issues/604)) ([ccfaa5d](https://github.com/futo-org/backups/commit/ccfaa5d716516fbb4009ceeb3b08ce5438c61e0e))
* **yucca sdk:** billing from integration ([#601](https://github.com/futo-org/backups/issues/601)) ([2483198](https://github.com/futo-org/backups/commit/248319856300603070af90135c62cc7cba4f43d4))
* **yucca-api:** email users about billing start, failed payments and cancellations ([#598](https://github.com/futo-org/backups/issues/598)) ([990c1fa](https://github.com/futo-org/backups/commit/990c1fa2d4775cb5e881926f9d65b2b1146a03fc))


### Bug Fixes

* **web:** clarify when storage billing is charged ([#602](https://github.com/futo-org/backups/issues/602)) ([126289d](https://github.com/futo-org/backups/commit/126289d489287edd9c707aa09b00d5dc979dcfb3))

## [1.38.0](https://github.com/futo-org/backups/compare/v1.37.0...v1.38.0) (2026-12-17)


### Features

* drop beta wipe messaging and show billing-aware pricing ([#593](https://github.com/futo-org/backups/issues/593)) ([4de05bd](https://github.com/futo-org/backups/commit/4de05bd11417acb528bda533c2c6afe930efecc8))
* send sdk and host version headers to every service ([#595](https://github.com/futo-org/backups/issues/595)) ([9138e60](https://github.com/futo-org/backups/commit/9138e605d3bfb3230c55e385fadf6ed321cf85b7))
* **web:** finer pricing slider steps and free-form size entry ([#596](https://github.com/futo-org/backups/issues/596)) ([cddfa6b](https://github.com/futo-org/backups/commit/cddfa6b6df6b9448d0da080d5a90f9f7ab5b2c6d))


### Bug Fixes

* **ci:** pull buildkit from the GCR mirror instead of Docker Hub ([#588](https://github.com/futo-org/backups/issues/588)) ([b2e759c](https://github.com/futo-org/backups/commit/b2e759c0cb19a84e4beedbf0670f169a15e3c6cb))
* **web:** show pricing minimum as price for size included ([#591](https://github.com/futo-org/backups/issues/591)) ([e25942c](https://github.com/futo-org/backups/commit/e25942c3d809d537313a06fcc65dd613cda27cd1))

## [1.37.0](https://github.com/futo-org/backups/compare/v1.36.0...v1.37.0) (2026-12-16)


### Features

* **web:** simplify billing pricing with a monthly cost estimate ([#585](https://github.com/futo-org/backups/issues/585)) ([cdf9960](https://github.com/futo-org/backups/commit/cdf996033aba91a1b93a05209c17a8b64a106822))
* **yucca-api:** charge the minimum usage at its own price ([#583](https://github.com/futo-org/backups/issues/583)) ([382b3c4](https://github.com/futo-org/backups/commit/382b3c47648812961293c7ff47270fbee26072c8))

## [1.36.0](https://github.com/futo-org/backups/compare/v1.35.1...v1.36.0) (2026-12-16)


### Features

* **admin:** billing admin API ([#505](https://github.com/futo-org/backups/issues/505)) ([1ff22f8](https://github.com/futo-org/backups/commit/1ff22f88d91b4da6e8d61acd71bd2e90a41bf1a0))
* **billing:** core API ([#495](https://github.com/futo-org/backups/issues/495)) ([12b17c1](https://github.com/futo-org/backups/commit/12b17c19db93cec5e3bd0461895d39b7543a2b29))
* **common:** add linux connection type ([#508](https://github.com/futo-org/backups/issues/508)) ([70e96ed](https://github.com/futo-org/backups/commit/70e96ed6acb284900163895c6bb3d3fc7791f646))
* **futo-backups-bot:** auto-grant the tester role to testing group members ([#572](https://github.com/futo-org/backups/issues/572)) ([2737a4a](https://github.com/futo-org/backups/commit/2737a4a27dee06e6655084a70b0d22e83c250d3d))
* **macos-app:** option to skip scheduled backups on metered connections ([#502](https://github.com/futo-org/backups/issues/502)) ([e62c55c](https://github.com/futo-org/backups/commit/e62c55cd297784e7e68bdba3cdf18effa395200b))
* **macos-app:** report the backup schedule to FUTO Backups ([#575](https://github.com/futo-org/backups/issues/575)) ([b5b34cd](https://github.com/futo-org/backups/commit/b5b34cdfe9ea61dda43b378484bef01d28a2e38e))
* **michael:** expose pprof on loopback with a mise capture task ([#578](https://github.com/futo-org/backups/issues/578)) ([906bfed](https://github.com/futo-org/backups/commit/906bfedf545384bbc6ac4fe3e32f06cc0fb8e605))
* **orchestration-api:** report backup schedules to FUTO Backups ([#574](https://github.com/futo-org/backups/issues/574)) ([4e93aac](https://github.com/futo-org/backups/commit/4e93aac8cb982bc733b3a99ac17b9848c3a7aa92))
* **orchestration-ui:** decimal storage units and a bit-units feature flag ([#577](https://github.com/futo-org/backups/issues/577)) ([3b83f16](https://github.com/futo-org/backups/commit/3b83f169389620a6722d1ced7661c540e1e2b173))
* **orchestration-ui:** dismiss backup modals on backdrop click ([#544](https://github.com/futo-org/backups/issues/544)) ([4bd2170](https://github.com/futo-org/backups/commit/4bd21709d393c2aac854d020845ae0f832a2fcb7))
* **web:** add billing pages ([#504](https://github.com/futo-org/backups/issues/504)) ([9d2daf5](https://github.com/futo-org/backups/commit/9d2daf58788f5050b408a3524ed9c80306254bef))
* **web:** show the live price and how the bill is calculated on the billing page ([#540](https://github.com/futo-org/backups/issues/540)) ([b38f2a6](https://github.com/futo-org/backups/commit/b38f2a64711dfbbef85d73ba020b1e9b935f828e))
* **windows-app:** report the backup schedule to FUTO Backups ([#576](https://github.com/futo-org/backups/issues/576)) ([7779999](https://github.com/futo-org/backups/commit/7779999a3d247aeec704a1a96bdbd453814c3b59))
* **yucca api:** billing requirements (min. billing & card requirement) ([#503](https://github.com/futo-org/backups/issues/503)) ([3f9a993](https://github.com/futo-org/backups/commit/3f9a993c493975d05af06bd753d41894d590785c))
* **yucca api:** delete expired tickets every hour ([#542](https://github.com/futo-org/backups/issues/542)) ([b4a2d68](https://github.com/futo-org/backups/commit/b4a2d686e1b10227ec1010490ef34a1084a7f5d0))
* **yucca api:** report when billing starts and its pricing model ([#534](https://github.com/futo-org/backups/issues/534)) ([5adc25e](https://github.com/futo-org/backups/commit/5adc25eafb6d4077ddcb9b07c98eb2229985b7e3))
* **yucca sdk:** send host app and version in telemetry ([#497](https://github.com/futo-org/backups/issues/497)) ([2567eb5](https://github.com/futo-org/backups/commit/2567eb54c7e27f826b88b948ead143614a30d1e6))
* **yucca-api:** email when a scheduled backup is missed ([#571](https://github.com/futo-org/backups/issues/571)) ([d393430](https://github.com/futo-org/backups/commit/d39343090591f855e6899845c11d9ff7e6501e45))
* **yucca-api:** staff announcements across all apps ([#573](https://github.com/futo-org/backups/issues/573)) ([91146ac](https://github.com/futo-org/backups/commit/91146ac1310686a8e65ec71d82daec99898b24d6))
* **yucca-api:** testing groups with use-limited invite links ([#543](https://github.com/futo-org/backups/issues/543)) ([9634850](https://github.com/futo-org/backups/commit/9634850694d7e46e1b35b505ad74a2280d047f1a))


### Bug Fixes

* **deps:** bump Go to 1.27.5 for security fixes ([#493](https://github.com/futo-org/backups/issues/493)) ([1b2c8fe](https://github.com/futo-org/backups/commit/1b2c8fe3f4def53786be2c44d8b90b2f449af11b))
* **web:** check again after a card payment until Stripe confirms the subscription ([20f1915](https://github.com/futo-org/backups/commit/20f1915096e9d04b96b2b4103500f3f681b935c5))
* **web:** format DeleteConnectionModal ([#570](https://github.com/futo-org/backups/issues/570)) ([43bc919](https://github.com/futo-org/backups/commit/43bc9199201a3cefc4caa54363864ee7bd946a51))
* **web:** poll until Stripe confirms card payment ([#533](https://github.com/futo-org/backups/issues/533)) ([20f1915](https://github.com/futo-org/backups/commit/20f1915096e9d04b96b2b4103500f3f681b935c5))
* **web:** run browser tests in a fixed locale ([#537](https://github.com/futo-org/backups/issues/537)) ([492f422](https://github.com/futo-org/backups/commit/492f4228ca05ca586bb65664ce613c47f39c8306))
* **yucca-api:** date the announcements migration after backup schedules ([#582](https://github.com/futo-org/backups/issues/582)) ([d9de151](https://github.com/futo-org/backups/commit/d9de151ab841e4fc5d321f7726616218f91eec2d))
* **yucca-api:** ignore stripe subscriptions to other products ([#539](https://github.com/futo-org/backups/issues/539)) ([e5137e3](https://github.com/futo-org/backups/commit/e5137e34f70d1227cce8b46a782886769b86482e))
* **yucca-api:** order the announcements migration after the tester role one ([#580](https://github.com/futo-org/backups/issues/580)) ([d89e452](https://github.com/futo-org/backups/commit/d89e45293c4ff7238bd21ea8a023bafb68369fc3))
* **yucca-api:** reorder announcements migration after tester role migration ([#581](https://github.com/futo-org/backups/issues/581)) ([6b47b77](https://github.com/futo-org/backups/commit/6b47b77ba645d1fc74d83f79b9bc415d28b83a74))


### Code Refactoring

* merge admin api/worker into yucca api ([#498](https://github.com/futo-org/backups/issues/498)) ([5d87fbb](https://github.com/futo-org/backups/commit/5d87fbb7d9f6674a8ade01de31099eb3266e6295))
* use the shared connection type list ([#506](https://github.com/futo-org/backups/issues/506)) ([2d22f91](https://github.com/futo-org/backups/commit/2d22f915a60f189b91652843470115d61dc20ed4))


### Miscellaneous Chores

* clean up weird prose ([933e16f](https://github.com/futo-org/backups/commit/933e16f251dea6461277ec28ac750bd7c6e32ba4))
* **web:** clean up weird prose ([#535](https://github.com/futo-org/backups/issues/535)) ([933e16f](https://github.com/futo-org/backups/commit/933e16f251dea6461277ec28ac750bd7c6e32ba4))


### Continuous Integration

* bump mise-action to v5.6.0 ([#500](https://github.com/futo-org/backups/issues/500)) ([100b203](https://github.com/futo-org/backups/commit/100b203da77cea4d33a6aa7f24bf05db0a4aab1c))

## [1.35.1](https://github.com/futo-org/backups/compare/v1.35.0...v1.35.1) (2026-12-08)


### Bug Fixes

* **orchestration-api:** catch telemetry log failures ([#485](https://github.com/futo-org/backups/issues/485)) ([bc1c86c](https://github.com/futo-org/backups/commit/bc1c86cf595821ef90b3e372df0bee133f1452c6))


### Continuous Integration

* **windows app:** fix release workflow ([#491](https://github.com/futo-org/backups/issues/491)) ([23624ca](https://github.com/futo-org/backups/commit/23624cacf0676acf92f17d4e0a3a6d09526516c0))

## [1.35.0](https://github.com/futo-org/backups/compare/v1.34.1...v1.35.0) (2026-12-07)


### Features

* **web:** link each connection type to its install guide ([#480](https://github.com/futo-org/backups/issues/480)) ([619c43a](https://github.com/futo-org/backups/commit/619c43a24b87bd72a147eb3edd642ca5a888f8c8))


### Continuous Integration

* **windows app:** code signing & signed update feed ([#425](https://github.com/futo-org/backups/issues/425)) ([f433593](https://github.com/futo-org/backups/commit/f43359336ac5b7eda9973b2a0b374e07d0f280fd))

## [1.34.1](https://github.com/futo-org/backups/compare/v1.34.0...v1.34.1) (2026-12-04)


### Bug Fixes

* **common:** log requests rejected before the logging interceptor ([#475](https://github.com/futo-org/backups/issues/475)) ([f2526df](https://github.com/futo-org/backups/commit/f2526dfbf9d8c65e77ceae7dbe7cd2b0663636e2))
* keep standalone connection identity across container recreation ([#473](https://github.com/futo-org/backups/issues/473)) ([41ff279](https://github.com/futo-org/backups/commit/41ff27969d1095de4dcada7486c2fc7354e79141))
* **orchestration-api:** stop calling yucca-api after its session is revoked ([#477](https://github.com/futo-org/backups/issues/477)) ([dc005f1](https://github.com/futo-org/backups/commit/dc005f157baf42b4075101450327d5eed12054ab))
* **yucca-api:** 400 on invalid OIDC callbacks and control characters in names ([#476](https://github.com/futo-org/backups/issues/476)) ([6cdb73e](https://github.com/futo-org/backups/commit/6cdb73e015f9f81dd96a258336b8beb780ccca5e))

## [1.34.0](https://github.com/futo-org/backups/compare/v1.33.0...v1.34.0) (2026-12-04)


### Features

* open the beta to everyone and move the Mac app to beta ([#465](https://github.com/futo-org/backups/issues/465)) ([e028b12](https://github.com/futo-org/backups/commit/e028b125545e7c27553a24a488cf8fb0ee3fc1cc))
* **orchestration-ui:** open the exclude picker at the backup paths' common parent ([#468](https://github.com/futo-org/backups/issues/468)) ([d071705](https://github.com/futo-org/backups/commit/d071705b477fd0c3a71e31c8ebfe7f52099651c1))
* **orchestration-ui:** show how much each backup uploaded ([#472](https://github.com/futo-org/backups/issues/472)) ([9b83d9f](https://github.com/futo-org/backups/commit/9b83d9fdf05a740bcd3313003797c94549883340))
* **windows-app:** sign update feeds with an ML-DSA-65 + ECDSA P-384 hybrid key ([#439](https://github.com/futo-org/backups/issues/439)) ([16a17e9](https://github.com/futo-org/backups/commit/16a17e92fa89d13b70aab879d229acd20cc595c8))
* **yucca-api:** let users delete connections with signed-in devices or backups ([#461](https://github.com/futo-org/backups/issues/461)) ([8fea64c](https://github.com/futo-org/backups/commit/8fea64c6fa9d7d2be73ec1f75d1d2f60efdc43f0))


### Bug Fixes

* **orchestration-ui:** drop the redundant started-backup toast ([#469](https://github.com/futo-org/backups/issues/469)) ([1c01fd6](https://github.com/futo-org/backups/commit/1c01fd69a3e8236c49ca854e92d0716fa8c4706b))
* **orchestration-ui:** link remote backups to the web app instead of deleting them ([#470](https://github.com/futo-org/backups/issues/470)) ([05788f5](https://github.com/futo-org/backups/commit/05788f59c49e534e1139a3ed76951dacf663c243))
* **web:** hide the progress bar stop dot ([#471](https://github.com/futo-org/backups/issues/471)) ([6566426](https://github.com/futo-org/backups/commit/656642689fb1001239a488929b1199e89806ccc8))
* **yucca-sdk:** label average backup time with the runs it covers ([#467](https://github.com/futo-org/backups/issues/467)) ([9842740](https://github.com/futo-org/backups/commit/9842740e4a7b9d15c64d895e8920d1d39d67da95))


### Documentation

* answer whether Immich's own database backups are still needed ([#466](https://github.com/futo-org/backups/issues/466)) ([02d6137](https://github.com/futo-org/backups/commit/02d61371e4697abb2f5b6455356022cbfba76fd1))

## [1.33.0](https://github.com/futo-org/backups/compare/v1.32.0...v1.33.0) (2026-12-03)


### Features

* **macos-app:** red menu bar cancel button ([#462](https://github.com/futo-org/backups/issues/462)) ([daa8c05](https://github.com/futo-org/backups/commit/daa8c05329693d4456e5e94eacd40610e77e3b41))


### Bug Fixes

* **macos-app:** space performance settings from their disclosure header ([#463](https://github.com/futo-org/backups/issues/463)) ([4458b19](https://github.com/futo-org/backups/commit/4458b192022b0a2f9a5f23f3d439d220cd9be124))
* **orchestration-ui:** put the status modal title in line with the close button ([#459](https://github.com/futo-org/backups/issues/459)) ([84196b8](https://github.com/futo-org/backups/commit/84196b80110f76d67144fdfafb17e5301d1a890f))
* **web:** make toasts clickable while a modal is open ([#458](https://github.com/futo-org/backups/issues/458)) ([30fa086](https://github.com/futo-org/backups/commit/30fa086cbd880c063db709a8ce25f33ed5d0db5c))
* **yucca sdk:** measure transfer speed from restic-proxy traffic ([#460](https://github.com/futo-org/backups/issues/460)) ([49cd7c4](https://github.com/futo-org/backups/commit/49cd7c445e2ad6acbcd368f833eb67269d2c5fea))


### Documentation

* cache sizing, source mount, databases, restores, encryption, time zone and SMB/NFS issues ([#456](https://github.com/futo-org/backups/issues/456)) ([c304bdb](https://github.com/futo-org/backups/commit/c304bdb2929ead72aa8f27c4a059d4374ee31f69))

## [1.32.0](https://github.com/futo-org/backups/compare/v1.31.0...v1.32.0) (2026-12-03)


### Features

* delete storage backends and connections ([#448](https://github.com/futo-org/backups/issues/448)) ([b88237e](https://github.com/futo-org/backups/commit/b88237ea48354def4156b9fe1d03dd3aafde2565))
* **standalone:** bind repositories as restore-only ([#443](https://github.com/futo-org/backups/issues/443)) ([3690201](https://github.com/futo-org/backups/commit/369020178b5e41f2a7346254b05972b8a5acda1b))
* **standalone:** import repositories created elsewhere with their key ([#438](https://github.com/futo-org/backups/issues/438)) ([73731b2](https://github.com/futo-org/backups/commit/73731b2416ee082dca81b0370303056cc15e73a8))
* **standalone:** per-backup excludes, PUID/PGID and grouped unreadable-path warnings ([#450](https://github.com/futo-org/backups/issues/450)) ([8a40416](https://github.com/futo-org/backups/commit/8a40416149e42a7dc6389de67423290ddc8dfb16))
* **standalone:** resume interrupted backups after restarts ([#452](https://github.com/futo-org/backups/issues/452)) ([76318b6](https://github.com/futo-org/backups/commit/76318b60056a35d52e1e5acb75c906d757102834))
* **standalone:** show live backup state with progress, speed and ETA ([#447](https://github.com/futo-org/backups/issues/447)) ([edb2904](https://github.com/futo-org/backups/commit/edb2904f6fd0e0e96f4b2fc53ce01c71c7cb7914))
* **standalone:** UI polish pass ([#455](https://github.com/futo-org/backups/issues/455)) ([71a8b74](https://github.com/futo-org/backups/commit/71a8b74e29594a648db7933c8cbbeaecc6893eed))


### Bug Fixes

* drop the storage estimate and size restic endpoints from the meter ([#446](https://github.com/futo-org/backups/issues/446)) ([75ad647](https://github.com/futo-org/backups/commit/75ad64753c26fe92b7d34125b257e00395edbd5c))
* **orchestration-ui:** path picker save guard, restore browser layout, rollback confirm, import unreadable reasons ([#445](https://github.com/futo-org/backups/issues/445)) ([b669beb](https://github.com/futo-org/backups/commit/b669beb709e359d33fb781bba4a36b796a52e529))


### Tests

* **yucca sdk:** drop duplicate makeJob key and fix spec types from [#450](https://github.com/futo-org/backups/issues/450) ([#453](https://github.com/futo-org/backups/issues/453)) ([aa4068a](https://github.com/futo-org/backups/commit/aa4068a96812c0cb44bfd22e0f48fdbb2f958b2c))
* **yucca sdk:** run backupFromHost restic in UTC so --time matches ([#454](https://github.com/futo-org/backups/issues/454)) ([1d4668d](https://github.com/futo-org/backups/commit/1d4668db6a2261ffba7a5714787ee738841a8b6d))

## [1.31.0](https://github.com/futo-org/backups/compare/v1.30.0...v1.31.0) (2026-12-03)


### Features

* accept ML-DSA-65-ES384 hybrid JWTs alongside ES256 ([#440](https://github.com/futo-org/backups/issues/440)) ([ae81527](https://github.com/futo-org/backups/commit/ae81527bea501c51bcdd5705e0a70c6c66130233))

## [1.30.0](https://github.com/futo-org/backups/compare/v1.29.1...v1.30.0) (2026-12-02)


### Features

* **connections:** rename connections without rebinding device logins ([#434](https://github.com/futo-org/backups/issues/434)) ([8a47fb7](https://github.com/futo-org/backups/commit/8a47fb7f4b1918150007c9a7a443227753bdf87b))
* **standalone:** run against external postgres with multiple replicas ([#437](https://github.com/futo-org/backups/issues/437)) ([f889eda](https://github.com/futo-org/backups/commit/f889eda0c260ac5cc966ace7ca6c8672e4581e1b))
* **standalone:** serve existing repositories from restic endpoints ([#435](https://github.com/futo-org/backups/issues/435)) ([c05641a](https://github.com/futo-org/backups/commit/c05641a8bcb1547f20d3541997b3c97e08e86455))
* **web:** show repositories under each connection ([#436](https://github.com/futo-org/backups/issues/436)) ([a0f49f3](https://github.com/futo-org/backups/commit/a0f49f31aea7344c5973f6ffc0b2007fd1e30976))
* **windows app:** ship LICENSE with Windows app & display in-app ([#433](https://github.com/futo-org/backups/issues/433)) ([ba900b9](https://github.com/futo-org/backups/commit/ba900b98c7557f5f3fd659729b761892204b86da))


### Bug Fixes

* **windows app:** make tray menu items work ([#431](https://github.com/futo-org/backups/issues/431)) ([720c8d9](https://github.com/futo-org/backups/commit/720c8d9bc59204c6a87975647eb60b0aba57a300))

## [1.29.1](https://github.com/futo-org/backups/compare/v1.29.0...v1.29.1) (2026-12-02)


### Bug Fixes

* **otel:** export up to 20000 series per metric ([#424](https://github.com/futo-org/backups/issues/424)) ([d90d7c0](https://github.com/futo-org/backups/commit/d90d7c013955f968ead81ea5d173a1569a4c7314))
* **windows app:** list only plugged-in USB devices by name ([#428](https://github.com/futo-org/backups/issues/428)) ([ba56faa](https://github.com/futo-org/backups/commit/ba56faa0cd81dcb3f2ab1ae6dba7c923a1b63465))
* **windows app:** performance fixes ([#427](https://github.com/futo-org/backups/issues/427)) ([1b4fa86](https://github.com/futo-org/backups/commit/1b4fa865b7ec65b9631f52faf5638127da0d1458))
* **windows app:** stop File Explorer flickering as it opens ([#426](https://github.com/futo-org/backups/issues/426)) ([ecbd8f1](https://github.com/futo-org/backups/commit/ecbd8f1b4c5c00b7688277bf64161cf98949e2f5))
* **windows app:** text box focus and dialog button styling ([#429](https://github.com/futo-org/backups/issues/429)) ([9ab72f1](https://github.com/futo-org/backups/commit/9ab72f1fd88e52cda27f1d826fbd2f46cbf68923))

## [1.29.0](https://github.com/futo-org/backups/compare/v1.28.0...v1.29.0) (2026-12-01)


### Features

* **standalone:** API keys for the orchestration API ([#423](https://github.com/futo-org/backups/issues/423)) ([97f935a](https://github.com/futo-org/backups/commit/97f935a6f6401195988d6b344359c8bc6d6dd9bb))
* **standalone:** restic endpoints proxied to on-demand repositories ([#420](https://github.com/futo-org/backups/issues/420)) ([375b95e](https://github.com/futo-org/backups/commit/375b95ed39c6000ecc0977b7cf469eb942a79d95))
* **yucca-api:** backup result email notifications with per-connection settings ([#421](https://github.com/futo-org/backups/issues/421)) ([92aabe8](https://github.com/futo-org/backups/commit/92aabe862723e04c1e497e55019576b7b8bb7912))

## [1.28.0](https://github.com/futo-org/backups/compare/v1.27.0...v1.28.0) (2026-12-01)


### Features

* **admin-web:** overview counts, sortable users, filterable repositories and per-user flag overrides ([#415](https://github.com/futo-org/backups/issues/415)) ([150cc31](https://github.com/futo-org/backups/commit/150cc31a00babc1978e84ae2339f7f12d244108d))
* **web:** open the Clerk account profile in-app ([#418](https://github.com/futo-org/backups/issues/418)) ([0fa7bc4](https://github.com/futo-org/backups/commit/0fa7bc465c787b051e69df31ec2b676a805e4eac))
* **yucca-api:** family billing accounts with invites ([#414](https://github.com/futo-org/backups/issues/414)) ([89ec671](https://github.com/futo-org/backups/commit/89ec67160ae6996c65c626adfc1b4f4bfb0213ca))


### Bug Fixes

* **web:** sign out of Clerk on logout ([#416](https://github.com/futo-org/backups/issues/416)) ([771eab3](https://github.com/futo-org/backups/commit/771eab35e43cf8c59f75de1afdb3e32e39c94b7b))
* **yucca-admin-api:** treat an IdP-rejected session token as unauthenticated ([#411](https://github.com/futo-org/backups/issues/411)) ([592b2d4](https://github.com/futo-org/backups/commit/592b2d49ee700a64d010e8a70f315a85b207d6bb))

## [1.27.0](https://github.com/futo-org/backups/compare/v1.26.0...v1.27.0) (2026-12-01)


### Features

* **admin-web:** admin UI with markdown email campaigns ([#394](https://github.com/futo-org/backups/issues/394)) ([5c58582](https://github.com/futo-org/backups/commit/5c58582086d853334412be883aebcab79e09f331))
* **web:** read the account page URL from PUBLIC_ACCOUNT_URL ([#400](https://github.com/futo-org/backups/issues/400)) ([6aef3ab](https://github.com/futo-org/backups/commit/6aef3abb0e14aabbce1d907ea5bd45b3458c253a))


### Bug Fixes

* **yucca-api:** strip zero-width characters from imported names ([#398](https://github.com/futo-org/backups/issues/398)) ([f8f906e](https://github.com/futo-org/backups/commit/f8f906ee9d188ce4bd213d64ae4e9d4f801fd530))


### Continuous Integration

* **windows app:** align with macOS workflow ([#397](https://github.com/futo-org/backups/issues/397)) ([d677cc2](https://github.com/futo-org/backups/commit/d677cc2d2081f3fc0f359f046846378432c37a69))
* **windows app:** fix broken workflow file ([#395](https://github.com/futo-org/backups/issues/395)) ([0fe1099](https://github.com/futo-org/backups/commit/0fe10994b2bcc78ba6004b3d5dde32cefb9f201e))

## [1.26.0](https://github.com/futo-org/backups/compare/v1.25.1...v1.26.0) (2026-12-01)


### Features

* **windows app:** foundations ([#381](https://github.com/futo-org/backups/issues/381)) ([a96e50b](https://github.com/futo-org/backups/commit/a96e50b5994f4d6a7787f069db0544e188ab3b49))
* **windows app:** functionality ([#385](https://github.com/futo-org/backups/issues/385)) ([7dcc39f](https://github.com/futo-org/backups/commit/7dcc39f9ffa6172706e2117aea4b69aed5120436))
* **windows app:** scaffold the project ([#383](https://github.com/futo-org/backups/issues/383)) ([1055c5f](https://github.com/futo-org/backups/commit/1055c5fe2eea0b9ae5730b9e562cad15088ec69e))
* **windows app:** user interface ([#386](https://github.com/futo-org/backups/issues/386)) ([e7e1f8d](https://github.com/futo-org/backups/commit/e7e1f8db3814b072be59778e4ca2184e93d49ac7))
* **yucca sdk:** add missing options to standalone app ([#373](https://github.com/futo-org/backups/issues/373)) ([a928dab](https://github.com/futo-org/backups/commit/a928dabc90c1c926af8518bb6039f76ecdfa4a67))
* **yucca-api:** add Zitadel to Clerk migration tasks ([#391](https://github.com/futo-org/backups/issues/391)) ([eace994](https://github.com/futo-org/backups/commit/eace99429cc1a89cf157db6c4d4c0e47ff2f451d))


### Bug Fixes

* **yucca api:** import migrations by file URL so they load on Windows ([#382](https://github.com/futo-org/backups/issues/382)) ([0bd3fb0](https://github.com/futo-org/backups/commit/0bd3fb0fb7ea93ed8eafb32d6a59ee35bd799981))
* **yucca-api:** skip Clerk legal consent check for imported users ([#393](https://github.com/futo-org/backups/issues/393)) ([9458f3e](https://github.com/futo-org/backups/commit/9458f3e0b7e967662b042fedc24baad2a9ea56e9))

## [1.25.1](https://github.com/futo-org/backups/compare/v1.25.0...v1.25.1) (2026-11-29)


### Bug Fixes

* close sign-in tabs ([#388](https://github.com/futo-org/backups/issues/388)) ([b7a226c](https://github.com/futo-org/backups/commit/b7a226c95b543283bd715034280554482fce24bf))

## [1.25.0](https://github.com/futo-org/backups/compare/v1.24.1...v1.25.0) (2026-11-26)


### Features

* **macos-app:** icon row for menu bar actions ([#376](https://github.com/futo-org/backups/issues/376)) ([dc19a0b](https://github.com/futo-org/backups/commit/dc19a0b23e740f9cee6e2aff0e90d58b3aeccfa2))


### Bug Fixes

* **macos-app:** replace stepper time pickers with a borderless time field ([#378](https://github.com/futo-org/backups/issues/378)) ([294d087](https://github.com/futo-org/backups/commit/294d087c686f76b14f0b74883f4cc28acb5a3dff))

## [1.24.1](https://github.com/futo-org/backups/compare/v1.24.0...v1.24.1) (2026-11-26)


### Bug Fixes

* **yucca sdk:** minor ui hardening ([#375](https://github.com/futo-org/backups/issues/375)) ([87da3e9](https://github.com/futo-org/backups/commit/87da3e9b2be0f7588d996319f84749ecbe85fc75))


### Continuous Integration

* skip deploy for macos-app and docs only commits ([#369](https://github.com/futo-org/backups/issues/369)) ([ffd269b](https://github.com/futo-org/backups/commit/ffd269b6af17fb811f5695fcafb87b65977c5be0))

## [1.24.0](https://github.com/futo-org/backups/compare/v1.23.0...v1.24.0) (2026-11-26)


### Features

* **yucca-api:** reusable named invite codes with use limits and metrics ([#367](https://github.com/futo-org/backups/issues/367)) ([e9df016](https://github.com/futo-org/backups/commit/e9df01639131978ac44549fc2d8dd79bf656ea00))

## [1.23.0](https://github.com/futo-org/backups/compare/v1.22.0...v1.23.0) (2026-11-26)


### Features

* **common:** add windows connection type ([#365](https://github.com/futo-org/backups/issues/365)) ([76c22ff](https://github.com/futo-org/backups/commit/76c22ff04a843f96a68a363ea3047f6dba75902c))
* **macos-app:** keep the Mac awake during backups and let scheduled backups wait for power, Ethernet or a dock ([#363](https://github.com/futo-org/backups/issues/363)) ([262ad6a](https://github.com/futo-org/backups/commit/262ad6ad25aac8e29424ed00fcdffe8c3ba1c031))
* **macos-app:** list exclusions in a searchable sheet ([#362](https://github.com/futo-org/backups/issues/362)) ([38f0183](https://github.com/futo-org/backups/commit/38f0183a82a56669c04b5c0a06c4220390f2132b))

## [1.22.0](https://github.com/futo-org/backups/compare/v1.21.0...v1.22.0) (2026-11-25)


### Features

* **macos-app:** add Back Up Now to the toolbar outside Overview and to the Dock menu ([#347](https://github.com/futo-org/backups/issues/347)) ([34e70ad](https://github.com/futo-org/backups/commit/34e70adf80e2275fa889d775104ea113af3d5db8))
* **macos-app:** apply HIG quick wins to menus, keyboard, text and accessibility ([#348](https://github.com/futo-org/backups/issues/348)) ([05a954a](https://github.com/futo-org/backups/commit/05a954a08ef907a8a9a88397cc510932d526b7b9))
* **macos-app:** ask for Touch ID or the Mac password before revealing or changing the recovery key ([#341](https://github.com/futo-org/backups/issues/341)) ([fc936b4](https://github.com/futo-org/backups/commit/fc936b4d35e09bed2698cfc7859d67776d00ffa4))
* **macos-app:** follow the system accent in the sidebar, tuck parallelism under Advanced and honor Increase Contrast ([#350](https://github.com/futo-org/backups/issues/350)) ([4e232dc](https://github.com/futo-org/backups/commit/4e232dc5c13ce67b30c6e54acfb52a1ef3e31b94))
* **macos-app:** notify once when a scheduled backup fails ([#351](https://github.com/futo-org/backups/issues/351)) ([749e51b](https://github.com/futo-org/backups/commit/749e51bdb65a2c7f5f95474f45cfa88df1a39765))
* **macos-app:** offer the onboarding folder presets when no folders are selected ([#343](https://github.com/futo-org/backups/issues/343)) ([42b5138](https://github.com/futo-org/backups/commit/42b5138fbd2883da1a4082b2bf1b4a076be220bb))
* **macos-app:** pick a Mac backup first, then check its recovery key ([#339](https://github.com/futo-org/backups/issues/339)) ([62cacbd](https://github.com/futo-org/backups/commit/62cacbd40acff5feed32da728e069d098679df2c))
* **macos-app:** show the total size of the selected folders while choosing them in onboarding ([#344](https://github.com/futo-org/backups/issues/344)) ([aa829d1](https://github.com/futo-org/backups/commit/aa829d1cce48f91005499a208780388a77cbe68c))
* **macos-app:** use native window titles and toolbar actions for each page ([#345](https://github.com/futo-org/backups/issues/345)) ([08157dd](https://github.com/futo-org/backups/commit/08157dd4b245238aaeda83c86f9bd42c3929e606))


### Bug Fixes

* **docs:** jump to content after hydration ([#354](https://github.com/futo-org/backups/issues/354)) ([e609a25](https://github.com/futo-org/backups/commit/e609a25a7e91581cd62829331aba59c99e3fceab))
* **macos-app:** drop the sent total from the upload speed card ([#342](https://github.com/futo-org/backups/issues/342)) ([9e2504c](https://github.com/futo-org/backups/commit/9e2504c5d6f943f6039fd75e696a0ce18d308538))
* **macos-app:** show friendly network errors and retry transient discovery failures ([#358](https://github.com/futo-org/backups/issues/358)) ([498a594](https://github.com/futo-org/backups/commit/498a5946ce0f00621b1f1104b44dac69c45b4216))
* **macos-app:** stack the menu bar panel's open, update and quit actions as full-width rows ([#346](https://github.com/futo-org/backups/issues/346)) ([8544508](https://github.com/futo-org/backups/commit/8544508142a986216e83fa0fc2c5235cf91d335e))
* **macos-app:** use the contrast-safe fill for the toolbar Back Up Now ([#356](https://github.com/futo-org/backups/issues/356)) ([d647610](https://github.com/futo-org/backups/commit/d647610aa64b4c0e55516096d0417c5063ce0d23))
* **michael:** move per-user request labels to client.request.count ([#359](https://github.com/futo-org/backups/issues/359)) ([fe4df7b](https://github.com/futo-org/backups/commit/fe4df7b60e4aee1d23bae3373459d4a1c27a121e))
* **yucca sdk:** gracefully fallback w. invalid TZ ([#353](https://github.com/futo-org/backups/issues/353)) ([acbd088](https://github.com/futo-org/backups/commit/acbd0880ba31a32730b9171785adc34b26b8a96c))


### Code Refactoring

* **macos-app:** rewrite app text in plain English ([#361](https://github.com/futo-org/backups/issues/361)) ([9020c52](https://github.com/futo-org/backups/commit/9020c527f965ac6fb6524f85aa404550fbaa6728))
* **macos-app:** use system button styles tinted with the brand indigo ([#349](https://github.com/futo-org/backups/issues/349)) ([51914c7](https://github.com/futo-org/backups/commit/51914c7b71f36e027a95cba5d049d79f3d30727a))


### Documentation

* add a Mac app setup page ([#360](https://github.com/futo-org/backups/issues/360)) ([4024bf2](https://github.com/futo-org/backups/commit/4024bf2ad9344607761d932f5c420702b9689cbe))


### Tests

* **macos-app:** give the disk snapshot timeout tests room on busy runners ([#357](https://github.com/futo-org/backups/issues/357)) ([b34f127](https://github.com/futo-org/backups/commit/b34f1275b2d6c34fb1869c2be97e40f1ee4d59e5))
* **macos-app:** run the cloud-only scan at normal priority in engine tests ([#355](https://github.com/futo-org/backups/issues/355)) ([a1e766a](https://github.com/futo-org/backups/commit/a1e766a28e6668daeb80ed6293200ee4b5830efd))

## [1.21.0](https://github.com/futo-org/backups/compare/v1.20.1...v1.21.0) (2026-11-24)


### Features

* **macos-app:** browse a snapshot and restore individual files and folders ([#332](https://github.com/futo-org/backups/issues/332)) ([c9e92ac](https://github.com/futo-org/backups/commit/c9e92acfd7c3bf5fad0bf4e1e7104a19bb753ee8))
* **macos-app:** configurable snapshot retention ([#319](https://github.com/futo-org/backups/issues/319)) ([8972a54](https://github.com/futo-org/backups/commit/8972a549fc84b12b9d7570129441fde1005eeb2b))
* **macos-app:** keep running in the menu bar when the window is closed or the app is quit ([#321](https://github.com/futo-org/backups/issues/321)) ([eae14db](https://github.com/futo-org/backups/commit/eae14db6a6113e7253d340d116965ccdb73b4103))
* **macos-app:** require macOS 26 so the app gets the current native controls ([4740842](https://github.com/futo-org/backups/commit/474084212d037277fd95740e769f356c73c9bc35))
* **macos-app:** show every file a backup with warnings skipped ([#314](https://github.com/futo-org/backups/issues/314)) ([d4d63f1](https://github.com/futo-org/backups/commit/d4d63f1527cea862ff49c7019bfec345cb3f1a27))
* **macos-app:** show restore progress with percent, bytes and items ([#334](https://github.com/futo-org/backups/issues/334)) ([682d5e8](https://github.com/futo-org/backups/commit/682d5e8e3081e5106951074aa292c92c329c86ee))
* **macos-app:** turn on open at login and update checks during onboarding ([#313](https://github.com/futo-org/backups/issues/313)) ([e257f43](https://github.com/futo-org/backups/commit/e257f43271c81f300cb77fb46256e366c5726682))
* **yucca-api:** report unsupported connection types in the device flow ([#304](https://github.com/futo-org/backups/issues/304)) ([08d2599](https://github.com/futo-org/backups/commit/08d25996116e98fc42bfad1f5bcd88a0d84da914))


### Bug Fixes

* **macos-app:** center setting controls next to two-line labels ([#330](https://github.com/futo-org/backups/issues/330)) ([169211f](https://github.com/futo-org/backups/commit/169211f3010b479583fdc9bbb6760663664bb258))
* **macos-app:** harden restore ([#337](https://github.com/futo-org/backups/issues/337)) ([1fb30dd](https://github.com/futo-org/backups/commit/1fb30dd9a23efc4ff0041e2c041112f9bb80e252))
* **macos-app:** keep each server's backup and offer existing ones instead of creating a new one ([#322](https://github.com/futo-org/backups/issues/322)) ([441f8ca](https://github.com/futo-org/backups/commit/441f8cae7dbdcbf30bb5213a30b9441774366fdc))
* **macos-app:** keep the night hours row inside the settings form ([#324](https://github.com/futo-org/backups/issues/324)) ([982ec4b](https://github.com/futo-org/backups/commit/982ec4b0f146da224f12b002c0356ad4a5c2517c))
* **macos-app:** lay out folder cards in two columns at every width ([#326](https://github.com/futo-org/backups/issues/326)) ([0fd89b7](https://github.com/futo-org/backups/commit/0fd89b7b20f7557602aa4a1aca0f0ab651d53446))
* **macos-app:** let dev builds auto-update to the next release ([#315](https://github.com/futo-org/backups/issues/315)) ([788e1ad](https://github.com/futo-org/backups/commit/788e1ad0400672ff69e0e62af3e2bf7a8019e1ad))
* **macos-app:** recover from network switches and cancel backups promptly ([#316](https://github.com/futo-org/backups/issues/316)) ([ed80e59](https://github.com/futo-org/backups/commit/ed80e59c88a0631cdb26a22bbb6fd0d8019f46eb))
* **macos-app:** rename "Reset This Mac" to "Unlink This Mac" ([#325](https://github.com/futo-org/backups/issues/325)) ([ea11517](https://github.com/futo-org/backups/commit/ea115175a29515687e4cd4febf5ac8da1f0a34b3))
* **macos-app:** reword the unlink and delete backup sheets in plain language ([#333](https://github.com/futo-org/backups/issues/333)) ([aaea170](https://github.com/futo-org/backups/commit/aaea17017cdd2e94d715efbfdf8d1726121dd678))
* **macos-app:** save the recovery key on a single line ([#323](https://github.com/futo-org/backups/issues/323)) ([2629ad7](https://github.com/futo-org/backups/commit/2629ad7ccd4fdbd5ecfdacbd26029c9a885cd51e))
* **macos-app:** shorten the restore destination prompt ([#328](https://github.com/futo-org/backups/issues/328)) ([04a83bd](https://github.com/futo-org/backups/commit/04a83bd9a303a6966dedc62c6d5004cf399dfb66))
* **macos-app:** use a native field for the upload limit and align setting text fields ([#335](https://github.com/futo-org/backups/issues/335)) ([dd8046f](https://github.com/futo-org/backups/commit/dd8046fad2218434e51f901aa6bbb46f373af6a6))
* **restic-proxy:** fail aborted uploads promptly between body reads ([#329](https://github.com/futo-org/backups/issues/329)) ([7b91ec4](https://github.com/futo-org/backups/commit/7b91ec4f6a21e5dbc81f7560838879a873eb0d41))


### Performance Improvements

* **macos-app:** stop backup progress from redrawing the whole window ([#317](https://github.com/futo-org/backups/issues/317)) ([a6b4981](https://github.com/futo-org/backups/commit/a6b4981f33a70184b05ddfc4a9964aa8befc29dd))


### Tests

* **macos-app:** give the cancelled cloud-only scan time to notice on busy runners ([#336](https://github.com/futo-org/backups/issues/336)) ([2375e55](https://github.com/futo-org/backups/commit/2375e5511f098f5e18a7c866c0e4eaf1e26144ac))
* **restic-proxy:** check progress coalescing by when the latest total arrives ([#331](https://github.com/futo-org/backups/issues/331)) ([ff8b927](https://github.com/futo-org/backups/commit/ff8b927cc3f58ccc85d64229e87c6f79e9d2b7bc))
* **yucca-api:** cover unsupported connection type in the device poll response ([#320](https://github.com/futo-org/backups/issues/320)) ([24058ba](https://github.com/futo-org/backups/commit/24058bae3919de9c58428358743b955c0deca553))

## [1.20.1](https://github.com/futo-org/backups/compare/v1.20.0...v1.20.1) (2026-11-24)


### Bug Fixes

* **ci:** create Mac releases with the release bot token ([#309](https://github.com/futo-org/backups/issues/309)) ([74b0426](https://github.com/futo-org/backups/commit/74b0426704025062a77470901004bcccda21c338))
* **ci:** request workflows access for the Mac release tag ([#312](https://github.com/futo-org/backups/issues/312)) ([c3a8daf](https://github.com/futo-org/backups/commit/c3a8daf87a754bbbb6b04237d2429c59128f5d9b))
* **macos-app:** remove server selection from release builds ([#311](https://github.com/futo-org/backups/issues/311)) ([71b0b5c](https://github.com/futo-org/backups/commit/71b0b5cd866b6562cfae4796e6a6c8aed4a1d4b4))

## [1.20.0](https://github.com/futo-org/backups/compare/v1.19.0...v1.20.0) (2026-11-24)


### Features

* **macos-app:** native macOS backup app ([#296](https://github.com/futo-org/backups/issues/296)) ([185aea4](https://github.com/futo-org/backups/commit/185aea4c4dc3a93742e53742abcaa2c708f8bb8e))

## [1.19.0](https://github.com/futo-org/backups/compare/v1.18.1...v1.19.0) (2026-11-24)


### Features

* **common:** add macos connection type ([#300](https://github.com/futo-org/backups/issues/300)) ([4eaed0e](https://github.com/futo-org/backups/commit/4eaed0eac87ae8261c502b3c49fd798e5f328aca))


### Bug Fixes

* **docs:** clarify that beta telemetry stops when backups are turned off ([#294](https://github.com/futo-org/backups/issues/294)) ([9071557](https://github.com/futo-org/backups/commit/90715579b887a7fc22554b31137e27edd0b185a7))

## [1.18.1](https://github.com/futo-org/backups/compare/v1.18.0...v1.18.1) (2026-11-17)


### Bug Fixes

* **yucca sdk:** skip the leader unlock if connection was dropped ([#289](https://github.com/futo-org/backups/issues/289)) ([497fcc0](https://github.com/futo-org/backups/commit/497fcc02b55fa71f89dfc4d7b8ab461a9e23725f))

## [1.18.0](https://github.com/futo-org/backups/compare/v1.17.0...v1.18.0) (2026-11-17)


### Features

* **web:** link to account and security settings in the dashboard header ([#282](https://github.com/futo-org/backups/issues/282)) ([7a22292](https://github.com/futo-org/backups/commit/7a22292a03288ec2b62ed0599b95eb4528617c2a))
* **yucca sdk:** cache repository names locally ([#227](https://github.com/futo-org/backups/issues/227)) ([40be1ed](https://github.com/futo-org/backups/commit/40be1ed5683d21019068679ca3edbb313498b79b))
* **yucca sdk:** deterministic default schedules based on installation id ([#218](https://github.com/futo-org/backups/issues/218)) ([ce7c0a8](https://github.com/futo-org/backups/commit/ce7c0a815e4762c9f9ac0c648adb32476a5fa1ad))
* **yucca sdk:** gate the Immich database backup alert behind a feature flag ([#219](https://github.com/futo-org/backups/issues/219)) ([39e1250](https://github.com/futo-org/backups/commit/39e12505db4067ce162b70016691150d67cb3b7a))
* **yucca sdk:** preview custom run times ([#288](https://github.com/futo-org/backups/issues/288)) ([a10ca90](https://github.com/futo-org/backups/commit/a10ca902421701641c73172882f9a58c121ced67))
* **yucca sdk:** record skipped scheduled backups in metrics history ([#287](https://github.com/futo-org/backups/issues/287)) ([0360677](https://github.com/futo-org/backups/commit/036067723b2576fab3b33976a0f0259fc0ce1b26))
* **yucca sdk:** show next backup time in setup modal ([#286](https://github.com/futo-org/backups/issues/286)) ([bd19fdf](https://github.com/futo-org/backups/commit/bd19fdfd8794213869467418ff46836a12185ff5))
* **yucca sdk:** show the scheduler time zone alongside schedule times ([#284](https://github.com/futo-org/backups/issues/284)) ([e0010c1](https://github.com/futo-org/backups/commit/e0010c14d30c3964a3a96763185649a53db9745a))


### Bug Fixes

* **orchestration-ui:** clearer snapshot menu labels for roll back and restore ([#213](https://github.com/futo-org/backups/issues/213)) ([5951e96](https://github.com/futo-org/backups/commit/5951e96e09841393cd392374a4ffcbae4185c08e))
* **yucca sdk:** always show active backup on Immich status card ([#279](https://github.com/futo-org/backups/issues/279)) ([83becff](https://github.com/futo-org/backups/commit/83becffdb22a150ed62a4c1f4289d8d258afe3bf))
* **yucca sdk:** apply Immich library exclusion patterns to backups ([#226](https://github.com/futo-org/backups/issues/226)) ([38496bc](https://github.com/futo-org/backups/commit/38496bcd623407bfa6b26429d7d4880016726698))
* **yucca sdk:** change cancel confirm dialog text ([#275](https://github.com/futo-org/backups/issues/275)) ([bda7d5e](https://github.com/futo-org/backups/commit/bda7d5ecd4ea8c64b27c0f63ee6bd6beee1ed215))
* **yucca sdk:** keep the leader lock on its own connection ([#281](https://github.com/futo-org/backups/issues/281)) ([31ccd27](https://github.com/futo-org/backups/commit/31ccd276692f591952c1103ea716bccbe9a8853b))
* **yucca sdk:** make 'X' skip starting a backup ([#276](https://github.com/futo-org/backups/issues/276)) ([71d4d8a](https://github.com/futo-org/backups/commit/71d4d8a4be71a68f1765d06a79453afd371e8b53))
* **yucca sdk:** skip scheduled backups for repositories with running/q'd backup ([#278](https://github.com/futo-org/backups/issues/278)) ([c031fc4](https://github.com/futo-org/backups/commit/c031fc425c35875b567300f0be5f3ebe7119fd8d))
* **yucca sdk:** use the same schedule description everywhere ([#283](https://github.com/futo-org/backups/issues/283)) ([9c3bc1c](https://github.com/futo-org/backups/commit/9c3bc1c70a54fc57aa617c8a90a20662316a995a))


### Documentation

* **legal:** cover support and Discord ticket data in the privacy policy ([#220](https://github.com/futo-org/backups/issues/220)) ([fa2578b](https://github.com/futo-org/backups/commit/fa2578b80d8cfd994a0f440ee9eae97c147fa683))

## [1.17.0](https://github.com/futo-org/backups/compare/v1.16.0...v1.17.0) (2026-11-12)


### Features

* **michael:** spread gateways evenly across nodes ([#207](https://github.com/futo-org/backups/issues/207)) ([ee47fcf](https://github.com/futo-org/backups/commit/ee47fcf8ab48d3fc26870887e6e5cd84ec70c412))

## [1.16.0](https://github.com/futo-org/backups/compare/v1.15.0...v1.16.0) (2026-11-11)


### Features

* **yucca sdk:** expose the restic connections override in bandwidth settings ([#200](https://github.com/futo-org/backups/issues/200)) ([c105f16](https://github.com/futo-org/backups/commit/c105f16441e9db3675eeb6be760c2d1781c666a0))


### Bug Fixes

* **yucca sdk:** clarify the Immich database backup alert ([#205](https://github.com/futo-org/backups/issues/205)) ([43f4f90](https://github.com/futo-org/backups/commit/43f4f9016b0528cefc76a92498b9551e94ba1140))
* **yucca sdk:** explain clearly when the restic binary is missing ([#201](https://github.com/futo-org/backups/issues/201)) ([7cc89dd](https://github.com/futo-org/backups/commit/7cc89dde6389c4dbf4bbff073db5f3b938fcc87b))
* **yucca sdk:** say clearly that the recovery key is one key ([#204](https://github.com/futo-org/backups/issues/204)) ([60733bc](https://github.com/futo-org/backups/commit/60733bc7aed161137a9c7b59347517229d02d240))


### Documentation

* add an FAQ page ([#192](https://github.com/futo-org/backups/issues/192)) ([8256ca9](https://github.com/futo-org/backups/commit/8256ca9c90e557a2776ea7a71ad659070803777c))


### Tests

* fix broken test ([#197](https://github.com/futo-org/backups/issues/197)) ([6254bd9](https://github.com/futo-org/backups/commit/6254bd9b1f19314a7f560b6e0e8c0b3a17984e6a))

## [1.15.0](https://github.com/futo-org/backups/compare/v1.14.0...v1.15.0) (2026-11-10)


### Features

* **standalone:** show the app version in the header ([#177](https://github.com/futo-org/backups/issues/177)) ([12174de](https://github.com/futo-org/backups/commit/12174de4f4d0c94a6db94df6f0c66e6aa8491fcf))


### Bug Fixes

* **standalone:** ship a multi-size favicon and apple-touch-icon ([#181](https://github.com/futo-org/backups/issues/181)) ([f00afe5](https://github.com/futo-org/backups/commit/f00afe529a84e5ea6ee073a13ec419d2cc06e50d))
* **yucca sdk:** drop Immich from str shared with the standalone ([#180](https://github.com/futo-org/backups/issues/180)) ([7c1e2de](https://github.com/futo-org/backups/commit/7c1e2de24bb34101b3dcfe573daa586bdf01e90a))
* **yucca sdk:** let the deleting snapshot toast be dismissed ([#178](https://github.com/futo-org/backups/issues/178)) ([30f4f73](https://github.com/futo-org/backups/commit/30f4f73bd4453ca84979c119726aa9af1b5f3a84))
* **yucca sdk:** only explain connectivity for failed jobs, not ones that finished with warnings ([#176](https://github.com/futo-org/backups/issues/176)) ([88c803d](https://github.com/futo-org/backups/commit/88c803d104d5f408761abbc583d739776cb3fb48))
* **yucca sdk:** skip empty local metrics upsert when stats fails ([#175](https://github.com/futo-org/backups/issues/175)) ([9adaf71](https://github.com/futo-org/backups/commit/9adaf71b95cb8be87eb21ea0e1c3348cc1acf16f))


### Documentation

* point Immich setup copy at the v3.4.0 release ([#191](https://github.com/futo-org/backups/issues/191)) ([d899068](https://github.com/futo-org/backups/commit/d899068935963a22bc0657472fa07884ffcbb0b0))


### Miscellaneous Chores

* **npm:** update dependency @vitest/browser (5.0.3 → 5.0.5) [security] ([#77](https://github.com/futo-org/backups/issues/77)) ([3198a25](https://github.com/futo-org/backups/commit/3198a25e184573d7c72e52a66bb8b9070176accd))
* **npm:** update dependency vite (8.3.2 → 8.3.3) [security] ([#79](https://github.com/futo-org/backups/issues/79)) ([8c04e4b](https://github.com/futo-org/backups/commit/8c04e4bf8e257df263d3d78e09e3b4602437502d))

## [1.14.0](https://github.com/futo-org/backups/compare/v1.13.1...v1.14.0) (2026-11-09)


### Features

* **api:** polling-style device code flow ([#186](https://github.com/futo-org/backups/issues/186)) ([7c9b288](https://github.com/futo-org/backups/commit/7c9b2884f540bc9867c363d39050b0544a3b3137))
* **yucca sdk:** poll device login ([#187](https://github.com/futo-org/backups/issues/187)) ([8146c49](https://github.com/futo-org/backups/commit/8146c49d27a52ac42a51a5cb8f89ba9ee9bf0aa8))

## [1.13.1](https://github.com/futo-org/backups/compare/v1.13.0...v1.13.1) (2026-11-06)


### Bug Fixes

* **yucca sdk:** skip the session guard when the host does not require sessions ([#183](https://github.com/futo-org/backups/issues/183)) ([824e1bb](https://github.com/futo-org/backups/commit/824e1bb3b722492624f2e0e84ebafea68ce071bd))
* **yucca sdk:** truncate tables on dev reset instead of dropping types ([#182](https://github.com/futo-org/backups/issues/182)) ([60bee40](https://github.com/futo-org/backups/commit/60bee409ff59d8306100ef1094805d296288b9bc))

## [1.13.0](https://github.com/futo-org/backups/compare/v1.12.1...v1.13.0) (2026-11-06)


### Features

* **futo-backups-bot:** turn on support mode from a ticket until it closes ([#162](https://github.com/futo-org/backups/issues/162)) ([925cd93](https://github.com/futo-org/backups/commit/925cd93df834b66e1f9aee4616ba80b6a3705894))
* **yucca sdk:** swap SQLite for Postgres ([#137](https://github.com/futo-org/backups/issues/137)) ([1b24c5f](https://github.com/futo-org/backups/commit/1b24c5fafdce1de15e1fb4283da38a02d973cc91))


### Bug Fixes

* **docs:** use the FUTO Backups icon for docs.futo.cloud ([#171](https://github.com/futo-org/backups/issues/171)) ([5297b51](https://github.com/futo-org/backups/commit/5297b518a8d4e2ef12966cfdb6d76f11c975c138))
* **orchestration-ui:** don't show "Yucca Server Error" for client-side fetch failures ([#159](https://github.com/futo-org/backups/issues/159)) ([bc3c566](https://github.com/futo-org/backups/commit/bc3c5663453747ac995b0b1b9933052f986f58f9))
* **orchestration-ui:** unambiguous backup ETA (M for months, max three units) ([#174](https://github.com/futo-org/backups/issues/174)) ([c69fcb7](https://github.com/futo-org/backups/commit/c69fcb7da12e28f463c8ff82df711289cb4cb846))
* **yucca-api:** fall back to given and family name when the name claim is missing ([#160](https://github.com/futo-org/backups/issues/160)) ([1dd0776](https://github.com/futo-org/backups/commit/1dd0776f37d2e4423d3b9e252a74be63883a381a))


### Miscellaneous Chores

* remove git-town ([#170](https://github.com/futo-org/backups/issues/170)) ([7d191c2](https://github.com/futo-org/backups/commit/7d191c2cccbea12ccf47111bdc727b5457a2f555))

## [1.12.1](https://github.com/futo-org/backups/compare/v1.12.0...v1.12.1) (2026-10-30)


### Bug Fixes

* **yucca sdk:** reattach the restore flow to an in-progress restore ([#118](https://github.com/futo-org/backups/issues/118)) ([a9cc691](https://github.com/futo-org/backups/commit/a9cc6918fe4e72a55701abe01db1494136af78c0))

## [1.12.0](https://github.com/futo-org/backups/compare/v1.11.5...v1.12.0) (2026-10-30)


### Features

* **web:** onboarding checklist and backup info on the dashboard overview ([#133](https://github.com/futo-org/backups/issues/133)) ([2722ba0](https://github.com/futo-org/backups/commit/2722ba02ad5fe88ee199626b89ae86e0f62a071c))
* **yucca sdk:** probe docs.futo.cloud on connectivity failures to tell the user's network from our outage ([#124](https://github.com/futo-org/backups/issues/124)) ([6fe2937](https://github.com/futo-org/backups/commit/6fe2937c15e2290f4fa57c4c069896a0ee46fb47))
* **yucca sdk:** skip restic's scan on parallel incrementals and estimate progress from the previous backup ([#143](https://github.com/futo-org/backups/issues/143)) ([ccc8bdd](https://github.com/futo-org/backups/commit/ccc8bdd9b8bc3c5d71ae3c7d2e5aaaf0f59746d0))
* **yucca sdk:** walk 64 directory entries at a time with futo's restic ([#142](https://github.com/futo-org/backups/issues/142)) ([e2a3637](https://github.com/futo-org/backups/commit/e2a3637bf6f91abf4c18e02fce5d371ca6109b98))


### Bug Fixes

* **e2e:** stop the k3d e2e cleanup from killing its own process group ([#136](https://github.com/futo-org/backups/issues/136)) ([4720c82](https://github.com/futo-org/backups/commit/4720c82ceed70e7702af89b197eae35aca3d6585))
* **yucca sdk:** ship support status, summary and error lines ahead of per-file lines ([#140](https://github.com/futo-org/backups/issues/140)) ([0a3d3b8](https://github.com/futo-org/backups/commit/0a3d3b83b717fa51352c29baca95f72150673ea9))


### Miscellaneous Chores

* **standalone-app:** ship restic with the parallel scan ([#141](https://github.com/futo-org/backups/issues/141)) ([e66332d](https://github.com/futo-org/backups/commit/e66332d7d0d1abbb3d1247887e94d00c14fdc66d))
* use futo's restic build in dev and ci ([#144](https://github.com/futo-org/backups/issues/144)) ([19a7a96](https://github.com/futo-org/backups/commit/19a7a96ca2bff5caa57f4676a10de5533ab63150))

## [1.11.5](https://github.com/futo-org/backups/compare/v1.11.4...v1.11.5) (2026-10-29)


### Code Refactoring

* **yucca sdk:** prefix all operation IDs with `futoBackups` ([#132](https://github.com/futo-org/backups/issues/132)) ([8cb37ab](https://github.com/futo-org/backups/commit/8cb37abbf29c8773db27603d7c77851802c78109))

## [1.11.4](https://github.com/futo-org/backups/compare/v1.11.3...v1.11.4) (2026-10-29)


### Code Refactoring

* **yucca sdk:** let consumers provide their own layout ([#126](https://github.com/futo-org/backups/issues/126)) ([92c0e1a](https://github.com/futo-org/backups/commit/92c0e1a07793483463f23e24411e0c8c67a626d1))
* **yucca sdk:** move routes under `/api/futo-backups` ([#125](https://github.com/futo-org/backups/issues/125)) ([7a40dd9](https://github.com/futo-org/backups/commit/7a40dd99619d633f3f45850a7fa7f7c7c4efac68))
* **yucca sdk:** wrap lingui for consumers ([#127](https://github.com/futo-org/backups/issues/127)) ([87888ac](https://github.com/futo-org/backups/commit/87888ac969ea40db36718ad64cba830a8b6cd446))


### Miscellaneous Chores

* include refactors in releases ([#129](https://github.com/futo-org/backups/issues/129)) ([133cc09](https://github.com/futo-org/backups/commit/133cc09cf43b9dac57d7ea187f11488e5a2a93ef))
* release all types ([#131](https://github.com/futo-org/backups/issues/131)) ([1025341](https://github.com/futo-org/backups/commit/1025341e268e1df6b10bbd26001fdd232968dfda))

## [1.11.3](https://github.com/futo-org/backups/compare/v1.11.2...v1.11.3) (2026-10-28)


### Bug Fixes

* **yucca sdk:** keep several support log batches in flight so fast output isn't dropped ([#119](https://github.com/futo-org/backups/issues/119)) ([a73d543](https://github.com/futo-org/backups/commit/a73d54382904f185e8220ed768dc882ee9bf550a))

## [1.11.2](https://github.com/futo-org/backups/compare/v1.11.1...v1.11.2) (2026-10-28)


### Bug Fixes

* **yucca sdk:** give every OpenAPI number a format so hosts can merge the document ([#110](https://github.com/futo-org/backups/issues/110)) ([5624c3b](https://github.com/futo-org/backups/commit/5624c3b793ef0e0add61adf6973536116bc5f544))

## [1.11.1](https://github.com/futo-org/backups/compare/v1.11.0...v1.11.1) (2026-10-28)


### Bug Fixes

* **yucca sdk:** browse a snapshot's files while the post-backup prune holds the lock ([#115](https://github.com/futo-org/backups/issues/115)) ([f020938](https://github.com/futo-org/backups/commit/f0209384141f4c83d628df64a7e272077e593208))

## [1.11.0](https://github.com/futo-org/backups/compare/v1.10.0...v1.11.0) (2026-10-28)


### Features

* **standalone-app:** pass RESTIC_WALK_CONCURRENCY through to restic ([#114](https://github.com/futo-org/backups/issues/114)) ([128e4f3](https://github.com/futo-org/backups/commit/128e4f3986561370f00f674edb0e47b6467c4cd5))
* **standalone-app:** ship restic from futo-org/restic ([#111](https://github.com/futo-org/backups/issues/111)) ([7f13feb](https://github.com/futo-org/backups/commit/7f13febcccc99c2f54b7224bff4d272487d43cf5))


### Bug Fixes

* **yucca sdk:** list snapshots without waiting on the post-backup prune lock ([#112](https://github.com/futo-org/backups/issues/112)) ([e54e1b7](https://github.com/futo-org/backups/commit/e54e1b712a7cbf0423114dfb362bf0411e932ef6))

## [1.10.0](https://github.com/futo-org/backups/compare/v1.9.0...v1.10.0) (2026-10-27)


### Features

* **yucca sdk:** show the stored name of local-backend repositories ([#106](https://github.com/futo-org/backups/issues/106)) ([3f2a7c0](https://github.com/futo-org/backups/commit/3f2a7c0dd73acc8d3a8e95619a0dc15967ec54b3))
* **yucca sdk:** time estimate on dash; better ETAs ([#104](https://github.com/futo-org/backups/issues/104)) ([b9a922d](https://github.com/futo-org/backups/commit/b9a922d25bf5a87d75129a5c160ada8c5ddfb0a3))


### Bug Fixes

* **support-logs-streamer:** export metrics every 15s, under vmagent's idle timeout ([#109](https://github.com/futo-org/backups/issues/109)) ([3f95d03](https://github.com/futo-org/backups/commit/3f95d03fdc9aa7ce392e035e7f8850875d4bd0bb))
* **yucca sdk:** keep the parent snapshot and retention across hostname changes ([#101](https://github.com/futo-org/backups/issues/101)) ([e0a80a7](https://github.com/futo-org/backups/commit/e0a80a79b25bacb4ffb31d45430780bdb4364e88))
* **yucca sdk:** prefix job enum schema ids so hosts' OpenAPI documents don't collide ([#108](https://github.com/futo-org/backups/issues/108)) ([34d3723](https://github.com/futo-org/backups/commit/34d3723f8b8da35f6ac93e3e4d558ac8311921e3))

## [1.9.0](https://github.com/futo-org/backups/compare/v1.8.1...v1.9.0) (2026-10-27)


### Features

* **emails:** mention no storage cap and no billing details in the beta invite ([#76](https://github.com/futo-org/backups/issues/76)) ([98258bc](https://github.com/futo-org/backups/commit/98258bcd4af7010254f9f32854327c3e6af37844))
* **support-logs:** support mode with restic -vv and opt-in log streaming to FUTO ([#105](https://github.com/futo-org/backups/issues/105)) ([8be2a5b](https://github.com/futo-org/backups/commit/8be2a5b564542c24b58882494301effab518bd37))
* **yucca sdk:** confirm before cancelling a running job ([#98](https://github.com/futo-org/backups/issues/98)) ([71f55ae](https://github.com/futo-org/backups/commit/71f55aede3a363c4126807d0d8de53f7f561d792))
* **yucca sdk:** job queue ([#4](https://github.com/futo-org/backups/issues/4)) ([75e9597](https://github.com/futo-org/backups/commit/75e959714c44493091436b1b4ad912dbedb261e0))
* **yucca sdk:** job status UI ([#9](https://github.com/futo-org/backups/issues/9)) ([73ef210](https://github.com/futo-org/backups/commit/73ef210288ea7b5dbe252fc8e4403f32d3d0e22f))
* **yucca sdk:** mark interrupted jobs as incomplete ([#6](https://github.com/futo-org/backups/issues/6)) ([143dbc7](https://github.com/futo-org/backups/commit/143dbc7fadd4c7b3b7d6ad7cc8dc3755cd85b0f9))
* **yucca sdk:** show absolute timestamps in backup history ([#97](https://github.com/futo-org/backups/issues/97)) ([0ae53c0](https://github.com/futo-org/backups/commit/0ae53c021d14f5f809a1251a58c3da6282a098bd))
* **yucca sdk:** tell backups apart in the restore picker and disable empty ones ([#102](https://github.com/futo-org/backups/issues/102)) ([83f23bf](https://github.com/futo-org/backups/commit/83f23bff0afbf0b323eca72cac7d90a73016a6d0))
* **yucca sdk:** warn when a schedule runs more than once an hour ([#99](https://github.com/futo-org/backups/issues/99)) ([4c10758](https://github.com/futo-org/backups/commit/4c1075852bf318174654890799edd15e188259cf))


### Bug Fixes

* **michael:** book a client disconnect as 499, not a backend failure ([#100](https://github.com/futo-org/backups/issues/100)) ([2681e0e](https://github.com/futo-org/backups/commit/2681e0e09e2e347d4f3343babd2908993e395d2b))
* **yucca sdk:** keep retention policy when changing other settings ([#2](https://github.com/futo-org/backups/issues/2)) ([df5373a](https://github.com/futo-org/backups/commit/df5373a0f69802a181d4bb8fe64cbdfd5f6902d3))
* **yucca sdk:** remove deleted repositories from this machine ([#103](https://github.com/futo-org/backups/issues/103)) ([9adc743](https://github.com/futo-org/backups/commit/9adc74331d7bd79be8f81715e8215bb644c9c0cd))
* **yucca sdk:** restore schema on import ([#1](https://github.com/futo-org/backups/issues/1)) ([b07ec8b](https://github.com/futo-org/backups/commit/b07ec8b65a0267ded5e8bbb1ebd9fc317443783b))
* **yucca sdk:** skip snapshot prune if warnings are present ([#3](https://github.com/futo-org/backups/issues/3)) ([660f228](https://github.com/futo-org/backups/commit/660f228afd2590c700625ef97635efb02237d285))

## [1.8.1](https://github.com/futo-org/backups/compare/v1.8.0...v1.8.1) (2026-10-23)


### Bug Fixes

* **yucca-metrics-worker:** publish beta backup count ([#60](https://github.com/futo-org/backups/issues/60)) ([7c5ce9a](https://github.com/futo-org/backups/commit/7c5ce9af2f3a3b73a618ff74dc45d9011e7aaebd))

## [1.8.0](https://github.com/futo-org/backups/compare/v1.7.0...v1.8.0) (2026-10-22)


### Features

* **columbo:** delayed ticket context ([#52](https://github.com/futo-org/backups/issues/52)) ([97179cb](https://github.com/futo-org/backups/commit/97179cb36eb417b722ab9750f64624c08660216b))
* **columbo:** repository source tools ([#47](https://github.com/futo-org/backups/issues/47)) ([f287a9f](https://github.com/futo-org/backups/commit/f287a9fdeeb318acbcfe9feacacfbd97b1ca1da8))
* **futo-backups-bot:** live invite availability ([#50](https://github.com/futo-org/backups/issues/50)) ([fd5229f](https://github.com/futo-org/backups/commit/fd5229f08d230faf33f8ba9fcea16d579200153a))
* **futo-backups-bot:** repeat investigations ([#46](https://github.com/futo-org/backups/issues/46)) ([de5f249](https://github.com/futo-org/backups/commit/de5f2491ba47b3ae675bc9a79d063a4e9c13a518))
* **futo-backups-bot:** ticket version context ([#48](https://github.com/futo-org/backups/issues/48)) ([da23448](https://github.com/futo-org/backups/commit/da23448490cdc297d25145ef33b858583d53ab17))


### Bug Fixes

* **futo-backups-bot:** ticket attachments ([#45](https://github.com/futo-org/backups/issues/45)) ([99ee29c](https://github.com/futo-org/backups/commit/99ee29c91b71ecf82c057eb51f502cf56ae51b3b))
* **yucca-api:** expired invite reservations ([#49](https://github.com/futo-org/backups/issues/49)) ([8fcd554](https://github.com/futo-org/backups/commit/8fcd55433cc5f52ff635fc55c456ebfa3f252e5f))

## [1.7.0](https://github.com/futo-org/backups/compare/v1.6.0...v1.7.0) (2026-10-22)


### Features

* **web:** dark mode ([#42](https://github.com/futo-org/backups/issues/42)) ([bf2bd7f](https://github.com/futo-org/backups/commit/bf2bd7fe3a2f9178b1864e83a31488cd1b327b89))


### Bug Fixes

* **michael:** return 499 when the client cancels a request ([#37](https://github.com/futo-org/backups/issues/37)) ([6d79cde](https://github.com/futo-org/backups/commit/6d79cdea286bae582c55ecfebbe3ba61ea28a7e0))

## [1.6.0](https://github.com/futo-org/backups/compare/v1.5.0...v1.6.0) (2026-10-22)


### Features

* beta details and source link in invite copy ([#31](https://github.com/futo-org/backups/issues/31)) ([0c725e2](https://github.com/futo-org/backups/commit/0c725e21779ebefd5602b095547dbe9cba20c57a))

## [1.5.0](https://github.com/futo-org/backups/compare/v1.4.0...v1.5.0) (2026-10-22)


### Features

* update to node.js 26 ([be544a9](https://github.com/futo-org/backups/commit/be544a931c98e5548f507bf204712648de8e0c92))


### Bug Fixes

* make `@immich/ui` a peer dependency & update to 0.90.0 ([#29](https://github.com/futo-org/backups/issues/29)) ([fbdcd7b](https://github.com/futo-org/backups/commit/fbdcd7b43ba00c8ec88c1b09fd2923d272e5eb3a))
* update to node.js 26 ([#28](https://github.com/futo-org/backups/issues/28)) ([be544a9](https://github.com/futo-org/backups/commit/be544a931c98e5548f507bf204712648de8e0c92))

## [1.4.0](https://github.com/futo-org/backups/compare/v1.3.0...v1.4.0) (2026-10-21)


### Features

* **yucca-metrics-worker:** export beta invite counts ([#24](https://github.com/futo-org/backups/issues/24)) ([40d94b0](https://github.com/futo-org/backups/commit/40d94b090d80e64678a6f0e710286ea99ac45245))

## [1.3.0](https://github.com/futo-org/backups/compare/v1.2.1...v1.3.0) (2026-10-21)


### Features

* **docs:** terms of service and privacy policy ([#20](https://github.com/futo-org/backups/issues/20)) ([b19cf21](https://github.com/futo-org/backups/commit/b19cf217b67f6b74f3c2394a08c7f8a445e7663a))
* **email:** send through resend instead of postmark ([#23](https://github.com/futo-org/backups/issues/23)) ([6628ee2](https://github.com/futo-org/backups/commit/6628ee211af433ccfdb55ddabf1e56120cbc011b))


### Bug Fixes

* **docs:** deploy production to the prod pages branch ([#21](https://github.com/futo-org/backups/issues/21)) ([cae3120](https://github.com/futo-org/backups/commit/cae3120b8fae2fa1a46b8b6e96a03e0f955cf28c))

## [1.2.1](https://github.com/futo-org/backups/compare/v1.2.0...v1.2.1) (2026-10-21)


### Bug Fixes

* **ci:** publish the standalone and restic-proxy images with multi-runner-build v4.1.0 ([#18](https://github.com/futo-org/backups/issues/18)) ([e171227](https://github.com/futo-org/backups/commit/e171227637a23cd15387d8c97812d0bb01c74dab))

## [1.2.0](https://github.com/futo-org/backups/compare/v1.1.0...v1.2.0) (2026-10-21)


### Features

* **emails:** rewrite the beta invite email copy ([#15](https://github.com/futo-org/backups/issues/15)) ([1794a10](https://github.com/futo-org/backups/commit/1794a10de1afe222df19b8293d9d6bfaf96624ab))

## [1.1.0](https://github.com/futo-org/backups/compare/v1.0.0...v1.1.0) (2026-10-21)


### Features

* **yucca sdk:** beta disclaimer notice ([#12](https://github.com/futo-org/backups/issues/12)) ([b223a50](https://github.com/futo-org/backups/commit/b223a5046c6b7bb7bec5997c330992ae35dac7a5))

## [1.0.0](https://github.com/futo-org/backups/compare/v0.55.1...v1.0.0) (2026-10-20)


### Bug Fixes

* **ci:** set the docs deploy environment and stage ([#10](https://github.com/futo-org/backups/issues/10)) ([a384ee9](https://github.com/futo-org/backups/commit/a384ee927f6c35a36d09a6635c847c24cf02ff58))
* **sdk:** reset snapshots on reconfigure ([#843](https://github.com/futo-org/backups/issues/843)) ([dfb3c14](https://github.com/futo-org/backups/commit/dfb3c147fe28c768458ad75b77ab7579ee170ff8))

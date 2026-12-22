# Speed test

Measures how fast a machine can upload to and download from FUTO Backups, at several connection
counts. Results are saved for the user and for support. Nothing acts on them: they never change
restic's settings.

## Parts

- **`restic-proxy speed-test`** runs on the machine that makes the backups. It joins the queue,
  moves the data and prints JSON lines. The apps spawn it and only add UI.
  `restic-proxy speed-test-image` turns a saved result into a PNG to share.
- **`yucca-api`** owns the queues, the lock and the results.
- **`speed-test`** receives and sends the test data. It runs as one replica on purpose, so its speed
  limits need no coordination. Uploads are discarded and downloads are random, so storage is never
  involved.

## A test

1. `POST /api/speed-tests` (`@RequireFeature('speed-test')`) joins the upload queue. The body carries
   the trigger (`manual` or `automatic`) and the machine's connection setting.
2. The client polls `GET /api/speed-tests/:id` every 2 s for its position. When it is next and the
   slot is free, the answer is `ready`, with a URL, the stages and a token (`aud: speed-test`, `dir`
   the direction, same keys as support logs).
3. The client calls `/v1/start` on the service within 10 s. The service asks
   `POST /api/internal/speed-tests/:id/start` first, which starts a lease a little longer than the test.
   The answer has a short key for `/v1/ping`, because the token is over 5 kB: sent with every ping, it
   would add 40 ms to the latency of a 1 Mbit/s line and take several percent of its upload.
4. The client uploads. The service reports the result to `POST /api/internal/speed-tests/:id/finish`.
   In one transaction that saves the upload, frees the slot and joins the download queue.
5. Steps 2 to 4 repeat for the download, and the test is finished.

A manual test measures 4, 8, 16 and 32 connections plus the machine's own setting (at most 128), and
takes 21 or 26 s in each direction. An automatic one measures only the machine's own setting, for 6 s at up to
1 Gbit/s. The server decides the stages (`utils/speedTest.ts`), so they can change without app releases.

Latency and jitter come from up to 20 pings on a warm connection before each transfer. They stop after
1 s once there are 5, so they cost little time on a slow line. Latency is the lowest round trip and
jitter the average change from one to the next. The apps show the upload's, or the download's when the
upload has none.

Latency under load (`loadedRttMs`) is the median of the pings sent during the transfer, from the end of
the first warm-up. One goes out every 250 ms, or as soon as the last is answered when that takes longer.
They use their own connection, so the number shows how long other traffic waits behind the test, not how
long the test's own data waits. It is null without an answer.

Whoever receives the data counts it. Uploads are counted by the service. Downloads are counted by the
client, because the gateway buffers up to 4 MiB per connection and the service's own count would run
ahead of a slow line. The service refuses a download count higher than what it sent.

## The lock

- There is one queue per site and direction, and `SPEED_TEST_MAX_CONCURRENT` (default 1) tests hold a
  slot in each. One user can download while the next uploads.
- Every change to a queue happens under
  `pg_advisory_xact_lock(hashtext('speed-test:<site>:<direction>'))`. Finishing an upload takes both
  locks, upload first.
- A slot is freed by the finish call, by the 10 s start deadline, or by the end of the lease. The
  service stops a test's traffic 2 s before its lease ends.
- Someone waiting who doesn't poll for 10 s is dropped. Automatic tests wait behind all manual ones.

Joining is refused with 429 and a `reason`: `already_queued`, `cooldown` (60 s between manual tests,
20 tests a day), `queue_full` (50 waiting), or `not_needed` (an automatic test on a connection that
already has a result for both directions).

## Results

`speedTestResults` keeps the newest 20 per user, and always the latest of each connection. Rows in
`speedTests` are only the queue, and are deleted 2 days after they were created, unless still in use. The worker exports the latest result of
each connection as `speed_test_*_bits_per_second`, `speed_test_latency_seconds`,
`speed_test_jitter_seconds` and `speed_test_{upload,download}_latency_seconds` (under load), labelled with the customer, connection and client.

A result also keeps the IP address that queued the test, as the gateway saw it. The API never returns
it. The worker looks up its country and network in the DB-IP Lite files built into its image, and adds
them to the metrics as `country`, `asn` and `asOrg`; the address itself never leaves the database.
`GEOIP_PATH` points at other files. Without a file, or for an address that is not in it, they are
`unknown`.

## Settings (yucca-api)

| Setting                          | Meaning                                                            |
| -------------------------------- | ------------------------------------------------------------------ |
| `SPEED_TEST_URL`                 | Public address of the service. Empty switches the feature off      |
| `SPEED_TEST_MAX_CONCURRENT`      | Tests at once per site and direction. `0` switches the feature off |
| `SPEED_TEST_MAX_BITS_PER_SECOND` | Speed limit of one test in each direction                          |

These are not in the topology file because michael refuses unknown fields there, and not in the
well-known documents because shipped SDKs refuse unknown keys.

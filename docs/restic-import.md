# Copy restic backups from B2 or Amazon S3

The pilot is off by default. The entry point is **Backups → Copy from B2 or S3**. The pilot copies a paused, nonempty restic repository to a new connection and repository in the paying account. It preserves encrypted snapshot files, key files, pack IDs, indexes and the original config. All original keys can still unlock the copy. There is no password field, source mutation, merge or ongoing synchronization.

## Customer flow

1. Create temporary read-only credentials scoped to the bucket or prefix. For B2 use a bucket-scoped application key with list and read access. For AWS use ListBucket on the selected prefix and GetObject on its objects. Session credentials are supported. The provider may charge for listing, retrieval and retries. The service only issues reads against source providers. It does not establish whether the supplied identity also has broader privileges.
2. Pause all backups, forget, prune and other writers before scanning. Supply a bucket, region and optional folder. A narrower prefix helps with large buckets or restricted credentials. The scan reads listings and bounded metadata samples. Locked or incomplete candidates cannot be selected.
3. Select one or more matches. The default allowance is **10 TB across the entire selection**. If you need more, open a private ticket in `#backups-support` and request the number of TB shown on screen. Never send credentials, restic URLs or passwords to support. Once approved, check the limit again or rescan if the scan expired. Review the monthly storage estimate and destination. Complete billing and refresh the estimate if necessary. Confirm the pause and start the import. Each repository has its own status and cancel control.
4. Keep the source unchanged through final verification. Replace expired credentials for the same source or repair billing and resume. A changed manifest requires a fresh scan. Cancelling removes the unpublished copy after outstanding work drains. Completed repositories remain available.
5. Copy the restic URL from the completed job. Treat the URL as a bearer secret. Set it as the local repository using the normal secret management for the backup client. Use the original password locally. Compare snapshot IDs, run a full restic check with data reads, and test restoring a file from an older snapshot. Change the backup schedule only after these checks. Revoke the temporary source key after the batch finishes. Keep the original until the restore is confirmed.

## Admission and copy limits

Only authenticated web sessions with the billing, connection-restic and restic-import features can use the API. Members whose storage is paid for by someone else cannot import. An active subscription within its current period, no recorded payment failure, and a live Stripe check for an attached, unexpired default card are required. Free storage alone does not qualify. Stripe is checked at quote, start, preparation, resume and publication. Object grants check local account and billing state. Quotes use the configured price, current account usage, entitlements and the restic per-object minimum. They expire after ten minutes. Storage metering starts at publication.

The pilot accepts regional AWS S3 and Backblaze B2 hosts derived from validated regions. Custom endpoints, old or hidden object versions, incomplete layouts, live locks and Glacier or Deep Archive retrieval are out of scope. Only the standard sharded S3 layout is accepted. Discovery looks for config at each prefix, validates key metadata and filenames, and requires data, index and snapshot objects. It samples encrypted metadata when small enough. Without the password the server cannot prove that the source is internally consistent or decryptable.

| Limit | Pilot setting |
| --- | --- |
| Discovery | One pending scan per user, ten scans per 30 minutes, 2,048 discovery pages, up to ten levels below the input and 24 candidate folders. Listing an identified repository uses separate pagination. |
| Repository | 128 key files, 256 MiB per object. Inventory streams in chunks of up to 128 entries. |
| Reservations | 10 decimal TB per batch by default, one unfinished batch per payer. Support can raise the account limit. |
| Active copies | Two repositories globally, one per batch, one outstanding object per agent |
| Lifetimes | 30 minutes for an unused scan, refreshed during discovery and at completion. Seven days per submitted batch, extended hourly on verified progress or on resume. Up to 24 hours awaiting credentials or billing within that window. |
| Retention | Clear sealed credentials and manifests once no copy can resume. Remove expired scans after a day and terminal batch history 30 days after batch expiry. Database backup retention still applies. |

## Request and transfer path

The API implements GET /api/imports and POST /api/imports/scans. POST /api/imports/:id/quote accepts discovered candidate IDs. POST /api/imports/:id/start accepts the quote ID and an explicit pause acknowledgement. Replaying a consumed quote returns the same batch. POST /api/imports/:id/credentials replaces source access. POST /api/imports/:id/resume retries after a billing pause. POST /api/imports/jobs/:id/cancel cancels one owned job. See the generated OpenAPI client for request types.

The scan ID becomes the batch ID. The API binds encrypted credentials to the owner and scan with authenticated encryption and a random data key wrapped by the deployment key. PostgreSQL holds the queue, per-repository UUIDs and 128-entry manifest chunks. A transaction serializes capacity checks and inserts all selected jobs. Each job is pinned to the chosen site and storage cluster. The pilot runs against one cluster and a single logical worker pool.

The Nest worker and a dedicated Michael import gateway share a pod. Control requests use loopback ports 3045 and 3046 with a shared random bearer token. The gateway holds the destination identity, checks the source inventory again and provisions a private staging bucket named for the new repository UUID. Agents poll the gateway over mutual TLS. A node gets a two-minute source GET URL for one object. It checks the ETag and ciphertext SHA-256 before sending the data over the storage network. It never receives the source secret, database access or RGW credentials.

The gateway checks the node and five-minute lease, rechecks the hash and writes only the assigned key with a create-only PUT. It reads back and hashes the destination before acknowledging the object. Restic S3 pack keys of the form `data/ab/abcdef…` become Michael keys of the form `data/abcdef…`. Lost acknowledgements can replay safely. Expired leases return to preparation. The worker rechecks the final source manifest against the original, checks the destination listing, writes config last and verifies the readback. A database transaction publishes the connection, repository, meter and job together. The new connection is a normal writable restic connection. No old schedules or write-once settings are inferred.

The scan returns a summary for each candidate. Preparation checks the same encrypted config and a digest of ordered object names, sizes and ETags, streaming each manifest into PostgreSQL. An interrupted initial preparation rebuilds its uncommitted manifest from the beginning. The gateway must confirm the expected inventory and the exact entry count before the worker can grant an object. Discovery has its own scheduling lock so a slow scan does not stall queued transfers. Verification compares the final source digest and a separate name and size digest for the flat destination layout.

## Support and staff controls

The customer opens a private ticket through **Get support** in [#backups-support](https://discord.immich.app). Use the linked account to identify the payer. Confirm the total source size and capacity, then go to **Users → account → Restic import limit** or open the payer from **Operations → Imports**. Choose **Change limit**, enter whole decimal TB and record the ticket reference. The allowance persists until staff change it or reset it to 10 TB. It applies to the sum of stored bytes across the selected repositories, including config. It does not change pricing or waive the payment check. Both the estimate and submission enforce the current value. Previously admitted jobs continue.

The staff imports page refreshes every ten seconds. Filter by user or state, inspect acknowledged bytes, last progress, retries, worker and agent contact, and open recent actions. Staff can pause, resume or cancel individual unfinished jobs. Cancellation permanently removes only the unpublished copy after the safety interval. A staff pause releases the slot and requires staff to resume. The user resolves any payment or credential failure. Pauses do not suspend expiry.

**Pause queue** prevents new scans, submissions, preparation and grants. Allow existing work to finish. Cleanup and expiry continue. Reopen only when agent contact and storage health are normal. The chart drain switch takes precedence. Staff changes require a reason. The audit table retains the staff identity, time, action and ticket reference. Keep customer secrets out of reasons.

**Emergency stop** interrupts work in flight. Use it during a storage or network incident, including when the queue is already paused. Choose a reason or enter an incident reference, then select **Stop all imports**. This commits an audit record, revokes active leases and returns interrupted work to the queue in one transaction. It also blocks discovery, verification and cleanup. Expiry and account safety checks continue. Already published repositories are unaffected.

Agents and the gateway check active leases once per second. A revoked lease or a failed check cancels the operation. Each check has a two-second timeout. The worker also watches for stop changes during local gateway requests. These timings are targets after the stop commits. A remote service can complete a write it already accepted. A stale acknowledgement cannot advance the cursor. Replayed objects are verified before progress advances.

Use **Clear emergency stop** to allow cleanup while keeping transfers paused. This operation must reference the exact stop being cleared. Then use **Reopen queue** to allow work to resume from the last verified object after source and billing checks. A deployment drain must also be lifted. Apply the matching worker and gateway before updating agents, and verify all agents have the lease check before relying on rapid interruption. An older agent may finish a download.

The admin API uses GET /api/import-operations with optional userId, state and offset. GET and PUT /api/import-operations/users/:id read and set the payer allowance. POST /api/import-operations/jobs/:id controls one job. PUT /api/import-operations/drain controls admissions. POST /api/import-operations/stop triggers the emergency stop. POST /api/import-operations/stops/:id/clear clears the current stop into a paused queue. All operations require an admin session.

## Enabling a pilot

Apply the AddResticImports and AddImportOperations migrations before upgrading the API and metrics worker. Build the matching API, worker, web, admin and Michael images. The Michael runtime includes a separate import-gateway executable. Build the Linux import-agent binary from packages/michael/cmd/import-agent for the selected hosts. Keep the public Michael service unchanged.

Configure these Kubernetes Secrets outside version control. The two charts reference the same master key. Rotate it only after all scans and transfers have ended. The current implementation supports one wrapping key.

| Default Secret | Keys and purpose |
| --- | --- |
| yucca-import-master | key holds 32 random bytes encoded as 64 hex characters |
| yucca-import-rpc | token holds an independent random value of at least 32 characters |
| yucca-import-storage | AccessKey and SecretKey for a dedicated, cluster-scoped RGW identity that can create, list, read, write and remove staging objects and empty buckets. Published buckets must remain accessible to the normal Michael identity and meter. Verify RGW ownership and policy in staging. |
| yucca-import-tls | tls.crt and tls.key for the private gateway, clients.crt for the agent CA, rgw.crt for the RGW server CA. Provider requests use public roots separately. |

Set resticImports.enabled and the same resticImports.cluster in the yucca-api and yucca-metrics-worker charts. The cluster must match active topology placement. Set the worker's resticImports.gatewayImage, rgwEndpoint (private HTTPS), rgwRegion and nodes (the exact client certificate common names). The worker and API require the existing Stripe configuration. The private ClusterIP service exposes TCP 8443 only. Provide a private route or TCP passthrough VIP reachable from the hosts, with a matching server certificate IP SAN. Avoid a public ingress. Permit source HTTPS on the WAN and gateway traffic over the private fabric. Install the matching import agent on each approved transfer host.

Configure each agent with the following environment variables. Keep the private key readable only by the service and use a distinct client identity per host.

| Variable | Required value |
| --- | --- |
| `IMPORT_GATEWAY` | HTTPS origin such as `https://gateway.example.org:8443`. Omit credentials, paths, trailing slash, query and fragment. The certificate must cover the host or IP. |
| `IMPORT_TLS_CERT` | Path to the PEM client certificate chain. Its common name must match one entry in the worker’s `resticImports.nodes`. |
| `IMPORT_TLS_KEY` | Path to the matching PEM client private key. |
| `IMPORT_GATEWAY_CA` | Path to the PEM CA bundle for the gateway server certificate. |
| `IMPORT_MBPS` | Download cap in whole Mbit/s, from 25 to 1000. Use at most 600 for the pilot to leave room for management traffic. |

Enable the three feature flags for pilot payers only. Check existing experimental testing groups before doing so. Ensure proxies, tracing, support tooling and logs never record credential bodies, presigned URLs or authorization headers.

## Operating and rolling back

Open **Backups / Restic imports** in Grafana for the queue, agent contact, worker heartbeat, verified throughput, remaining bytes, outcomes and staging. **Logs / Restic imports** filters structured events by component. Filter with `jobId:="<uuid>"` or `scanId:="<uuid>"`. Log events contain identifiers and bounded error codes. Staff reasons stay in the database. Check systemd restarts, WAN load, RGW latency and customer backup errors alongside the import metrics.

The admin API and worker each read the emergency audit history every ten seconds. `restic_import_emergency_hold` stays set from activation through recovery until staff explicitly reopen. `restic_import_last_stop_seconds` preserves a brief stop that falls between evaluations. The critical Grafana rule has no pending period. It reports an ongoing hold, or a recent activation and reopening for the first five minutes after activation. Check the actual queue state before responding. A normal queue pause does not trigger this rule.

The worker samples the other `restic_import_*` gauges every 15 seconds. Agent liveness uses a five-minute window. `restic_import_verified_bytes_total` counts acknowledged ciphertext after readback and `restic_import_events_total` records worker outcomes. The storage meter records `rgw_import_staging_bytes` by storage cluster and site. Confirm that the configured private Service is visible to kube-state-metrics and that Grafana evaluates the missing-worker rule when the worker stops. Confirm alert delivery in a controlled pilot. Publicly routable DNS and private gateway connectivity must work from the restricted unit. Start with one non-monitor node and a small fixture. Exercise a second node only after observing normal backup traffic. There is no automatic latency feedback controller.

Set resticImports.drain on **both** charts to stop new submissions, preparation and agent grants while keeping cancellation, expiry and cleanup available. This does not extend retention deadlines. Allow any in-flight requests to finish. Keep certificates, wrapping key and gateway access in place until cleanup has completed. Disable the agents and charts only after the queue is empty. Never downgrade the schema while jobs remain.

Cleanup checks for a published repository before deleting anything. Each successful cleanup pass deletes up to 1,000 objects or runs for roughly 15 seconds. A partial pass updates last progress and retries on the next cycle. An unconfirmed bucket must carry the expected staging marker. Ambiguous ownership, a failed bucket deletion or an interrupted create can require manual reconciliation. Inspect the job UUID, placement, bucket owner and published repositories before taking action. Never repurpose a job UUID.

Before enabling customer traffic, verify real B2 and S3 pagination, permissions, conditional reads, provider fees, Stripe test-mode events, RGW conditional PUT and bucket ownership, cancellation during a write, pod restart, mTLS rotation, WAN routing and a full restore through the deployed restic endpoint. Automated tests use local provider and RGW fixtures.

# Connections

A **connection** is what backs up a user's account. It makes "what is using this
account" first-class, so usage can be attributed and billed per source and so a
user can run more than one backup client against one account.

```
Billing account ──1:N──> User ──1:N──> Connection ──1:N──> Repository ──1:1──> S3 bucket (via michael)
```

- **Billing account**, the **billing unit** (plan/quota live here). Owned by one user and
  shared by a family; see [families.md](families.md).
- **User**, the account; belongs to exactly one billing account.
- **Connection**, attribution + capability + billing-rollup unit. Carries a
  `type`; device-flow sessions bind to one; usage rolls up here.
- **Repository**, the restic repo / bucket; per-repo metering happens here
  (`repositoryMeter`). Every repository has a NOT-NULL `connectionId`.

Connection→Repository is 1:N (a restic connection is reused across repositories);
a repository belongs to exactly one connection. `POST /connections/:id/adopt`
re-parents the caller's own repositories onto the target connection when they sit
on the user's **default** connection or on another connection **of the same type**.
It works per repository: it moves what it can and answers
`{ adopted, skipped: [{ id, reason }] }`, where `reason` is `NOT_FOUND` (missing, or
another user's) or `OTHER_CONNECTION_TYPE`. It never creates the default connection.
Adopting from a
same-type connection is what lets a client whose identifier changed reclaim its
repositories instead of leaving them on a stale connection (see *Names*). Nothing
else changes on the repository: write-only stays per repository, and both
connections belong to the same user and so to the same billing account; usage
moves to the new connection's rollup on the metrics worker's next pass.

### Names

A connection has two names:

- **`clientName`**, the instance identifier the client sent at device login
  (`connection_name`: the macOS/Windows machine name, the Immich/standalone external
  host, or an installation identifier, see below). Set when the row is created and
  changed only by a device login that reuses the connection under a new identifier
  (see *Orchestrator identity*). Device login finds-or-creates on
  `(userId, type, clientName)`, so this is what binds a returning client to its
  connection. Not exposed by `GET /connections`.
- **`name`**, the user-facing label. Starts equal to `clientName`; `PATCH
  /connections/:id` (the web Connections page's *Rename* action) changes only this.
  Everything that shows a connection (web, notification settings, backup-status
  emails) reads `name`.

Matching on `name` instead would make a rename look like a brand-new client:
the next login from the macOS/Windows app or an Immich/standalone instance would
create a fresh empty connection, bind its session there, split its billing
rollup, and the native apps' "delete backup" flow would then delete the wrong,
empty connection. Clients need no changes: they never read connection names.

A native client whose identifier itself changes (machine rename) still gets a
new connection, as before renames existed. The orchestrator (standalone
container, Immich integration) does not: see *Orchestrator identity*.

### Orchestrator identity

An orchestrator instance with an external base URL sends that URL's host. One
without sends `<type>-<first 8 hex of its installation id>`, e.g.
`standalone-7c9e6679`. The installation id is a random UUID generated once and
kept in the instance's state database (`futo_backups_config`, key
`installation-id`), so it survives container recreation as long as the state
does; the state also holds the encryption key, so losing it is a new
installation anyway.

It used to send `os.hostname()`, which inside Docker is the container id. Hosts
such as Unraid recreate the container on every update, so each sign-in created
a new empty connection and bound the live session to it, and the repositories
only followed if adoption succeeded. Deleting that empty connection from the web
signed the instance out, and signing in again forked once more.

To keep one connection per instance, the orchestrator's device login
(`POST /auth/oidc/device/token`) also sends:

- **`connectionId`**, the connection of the session it is replacing (read with
  `GET /auth` and the stored token, when that token still works);
- **`repositoryIds`**, the remote ids of its FUTO Backups repositories.

yucca-api gathers the user's connections of that type that match any of them
(that id, that `clientName`, or holding one of those repositories) and keeps the
one holding the most of the instance's repositories (then the most repositories,
then the previous connection, then the one with the same `clientName`). The
others are merged into it in one transaction: the instance's repositories move
over, and a duplicate left without repositories has its sessions moved over and
is deleted. A duplicate that still holds other repositories is left alone. The
kept connection's `clientName` becomes the new identifier; its `name` is kept.
This also repairs instances already split by the old behaviour on their next
sign-in.

After the login the orchestrator still adopts its repositories, revokes the
session it replaced (`GET /auth/logout` with the old token), and stores how many
repositories adoption could not move (other than ones missing on the service).
The standalone UI shows that count as a persistent warning with a *Log in again*
action, and the device-flow poll returns it as `strandedRepositoryCount`.

The name starts out as that identifier; users rename it from the web.

### Default connection and deletion

The **default** connection is the user's oldest `immich` connection. Repositories
created without a device session, and legacy device logins that send no
`connection_type`, land there. It is created lazily by the first of those, not at
signup. Creating it at signup used to leave an empty "Immich" connection next to
the real `photos.example.com` one once an Immich instance logged in.

`DELETE /connections/:id` (the web Connections page's *Delete* action, and the
native apps' "remove this Mac/PC" flow) refuses:

- **400**, the connection still owns repositories, `force` or not. A repository
  created between that check and the delete trips the `repositories` FK
  (`RESTRICT`) and also answers 400;
- **409**, a device session is bound to it (`sessionCount` in `GET /connections`),
  unless the caller *is* one of those sessions (that exception is what lets a
  native app delete its own connection), or `?force=true` is passed;
- **409**, with `force`, a device on it was seen in the last 15 minutes (`inUse`
  in `GET /connections`, from `lastSeenAt`), unless `?confirmInUse=true` is also
  passed. The web modal then says the connection is in use by a running instance
  and that deleting it signs it out, and needs a checkbox before it sends both.

`force` exists because sessions never expire and every device login creates a
new one, so a wiped, lost or reinstalled device leaves sessions nobody can sign
out, and the connection would otherwise stay undeletable from the web forever.
Forcing deletes the connection and its sessions cascade with it:

- every bound device gets 401 on its next yucca-api call and must sign in again;
  device login finds-or-creates on `(userId, type, clientName)`, so it comes back
  as a **new** connection (the old name and notification preferences are gone);
- michael JWTs already minted for non-revocable types stay valid until they
  expire (`JWT_EXPIRES_IN`), since michael never consults sessions;
- a device whose session sits on this connection while its repositories still
  sit on the default connection (legacy, never adopted) passes the 400 check and
  stops backing up until it signs in again.

The web modal offers *Sign out and delete* when `sessionCount > 0` and the
connection holds no repositories.

### Deleting a connection together with its backups

`force` never deletes backups: it needs only the session cookie, so a stolen
session would otherwise be enough to wipe an account. Deleting backups needs a
**ticket**, the same step-up as `DELETE /repository/:id`, scoped to the
connection instead of one repository:

1. `POST /auth/ticket` with `{ action: 'connection.delete', connectionId }`
   (exactly one of `repositoryId`/`connectionId`, enforced by the DTO and the
   `tickets_target_check` constraint). Refused with 400 while any of the
   connection's repositories is write-only: disable write-only first, which is
   its own ticketed step.
2. The browser re-authenticates at the IdP and lands on `/tickets/:id`.
3. `DELETE /connections/:id/with-backups?ticketId=` (ticket cookie, no session)
   locks the connection row, re-checks write-only, writes one
   `repository.delete` audit entry per repository, then deletes the
   repositories and the connection in one transaction; sessions cascade.

This is what lets a user clean up after a lost or wiped device, whose backups
could otherwise only be deleted from the device that made them. Only the
database rows go: nothing here deletes bucket data (michael's
`DELETE /{repo}` is unimplemented), and the metrics worker stops metering the
bucket once its row is gone. A still-running device keeps a minted michael
token until it expires.

The default is not special-cased. Deleting an empty default just makes the next
oldest `immich` connection the default, or a new one is created on demand.

## Types (a code registry)

The set of connection types and their behavior is **code**, not data, only
per-user/instance state is data. The descriptor lives in
`packages/common/src/connections.ts` (`ConnectionTypeInfos`), exported from
`@common/server`. Adding a type is a one-object change there.

| Type | Metering tiers | Reports activity | Min object size | Revocable | Self-serve flag |
|---|---|---|---|---|---|
| `immich` | storage, transfer, activity | yes | 0 | no | none (always on) |
| `standalone` | storage, transfer, activity | yes | 1 MiB | no | none (always on) |
| `restic` | storage, transfer | no | 1 MiB | yes | `connection-restic` |
| `macos` | storage, transfer, activity | yes | 1 MiB | no | none (always on) |
| `windows` | storage, transfer, activity | yes | 1 MiB | no | none (always on) |
| `s3` *(future)* | storage | no | 1 MiB | yes |, |

### Metering tiers

Billing keys off **storage**, the only universal tier.

| Tier | Source | immich | standalone | restic | macos | windows | s3 |
|---|---|---|---|---|---|---|---|
| **Storage** (bytes, objects) → **billed** | RadosGW | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Transfer | michael | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ |
| Activity (backup start/end) | client | ✅ | ✅ | ❌ | ✅ | ✅ | ❌ |

## Billing rollup

`yucca-metrics-worker` meters each repository from RadosGW every 5 minutes, then
rolls the readings up per connection into the `connectionMetrics` table
(`sizeBytes`, `objectCount`, `billableBytes`, `repositoryCount`). `GET /connections`
returns the rollup per connection.

**Billable bytes** apply a per-type object-size floor via
`billableBytes(type, sizeBytes, objectCount)`:

```
billableBytes = max(sizeBytes, objectCount * minObjectSizeBytes)
```

immich is exempt (floor 0 → billed at raw size). Every other type, standalone
included, bills each object at a minimum of 1 MiB. RadosGW exposes only total
size + object count (no per-object histogram), so this is an **aggregate
approximation** of
`Σ max(objectSize_i, 1 MiB)`, it under-counts a repo that mixes large and small
objects, but restic writes large pack files so `sizeBytes` dominates and the
floor only bites for tiny/new repos or many-small-object raw-S3, the intended
cases. Exact per-object billing (S3 `ListObjects`) is a documented future option.

*(This produces billable-bytes only. Pricing/plan/quota is a separate later layer.)*

## Revocation: postgres truth, layered caches, bounded grace

restic tokens are long-lived, so their liveness is checked against the **source
of truth, postgres** (`resticTokens`), fronted by yucca-api's internal
introspection endpoint and two cache layers in michael:

```
michael request ──> L1 (per-process, fresh 60s / grace 30min)
                      └miss──> L2 (shared valkey, yucca:michael:verdict:<jti>, TTL 5min)
                                 └miss/error──> GET yucca-api /internal/restic-tokens/:jti  (postgres)
```

- **Introspection** (`GET /internal/restic-tokens/:jti`, shared-secret header
  `X-Introspection-Secret`) answers `{active}`: minted, unrevoked, unexpired,
  **owner enabled** (disabling an account kills its credentials; re-enabling
  restores unexpired ones). Unknown, malformed, revoked, expired, and
  disabled-owner jtis all answer `active:false`.
  The route is **unreachable from the public internet**: the gateway
  short-circuits `/api/internal/*` to a bare 404 (`HTTPRouteFilter
  internal-404` shadowing the `/api` rule), so only pod-to-pod traffic,
  admitted by `allow-ingress-yucca-api`, ever reaches it; the shared secret
  is the second wall, not the only one.
- **Mint** writes only the postgres row, no cache writes; the first request
  populates the caches read-through.
- **Revoke** flips the DB row, then best-effort **DELs the L2 verdict key**,
  the revoke lands on every michael replica within ~the L1 fresh TTL
  (`REVOCATION_FRESH_TTL_MS`, default 60 s). A *missed* DEL self-heals when the
  L2 entry's TTL (`VERDICT_CACHE_TTL_MS`, default 5 min) lapses and the next
  miss re-asks postgres, no reconcile job exists or is needed.
- **Valkey restart/outage is harmless**: L2 is pure cache, a miss or error
  falls through to introspection. (This is why the old marker model's
  restart-deny-window and reconcile cron are gone.)
- **Introspection outage** (yucca-api/postgres unreachable): michael keeps
  honoring a *previously-valid* jti until a bounded **grace** window elapses
  (`REVOCATION_GRACE_MS`, default 30 min), then fails **closed**. The horizon is
  anchored to the last *authoritative* confirmation (L2 hits carry the entry's
  age via PTTL), so 30 min is a true end-to-end bound; repeated failures are
  also debounced (a short backoff gates introspection dials, so an outage never
  turns restic's request concurrency into a control-plane storm). A jti never
  confirmed valid is denied immediately, bounded grace, then deny.
- michael **skips** the check entirely for non-revocable types (immich, whose
  access rides the device-flow session): `REVOCABLE_CONNECTION_TYPES` (default
  `restic`) mirrors the descriptor's `revocable` set.

michael enforces validity only where `TOKEN_INTROSPECTION_URL` is set (primary
regions, secondaries have no local yucca-api and run with checking off). The
valkey is the **generic shared platform cache** (`charts/apps/redis`, ephemeral
by design, keys namespaced `yucca:<service>:<purpose>:*`); the verdict cache is
its first tenant, with michael rate limiting a likely second.

## Self-serve restic

A user with the `connection-restic` flag can stand up a restic backup in one call:

- **`POST /connections/restic`**, get-or-create the user's restic connection,
  create a repository under it, mint a **long-lived** rest: URL, and return
  `{ connection, repository, url, jti, expiresAt }`. Idempotent on the connection
  (reused across repositories). Gated on `connection-restic` (403 without).
- **`POST /repository/:id/restic`**, mint a URL for an existing repository.
  Optional `expiresIn` and `label`. **Long-lived tokens are revocable-only**: for
  restic repositories the default is `RESTIC_JWT_EXPIRES_IN` (90d), capped at
  `RESTIC_JWT_MAX_EXPIRES_IN` (365d); for non-revocable types (immich, michael
  never validity-checks them) the token keeps the short session-JWT lifetime
  (`JWT_EXPIRES_IN`, 1d) and a custom `expiresIn` is rejected.
- **`GET /repository/:id/restic-tokens`**, list a repository's minted tokens
  (owner-scoped).
- **`DELETE /restic-tokens/:jti`**, revoke your own token (owner-scoped; unknown
  or other-owner jtis 404 identically, so ownership isn't leaked). Invalidates
  michael's cached verdict.

The `/connections` surface (list, create, adopt, manage) is open to **every**
authenticated user; the individual non-default *type* is flag-gated on every
**credential-creating** operation, creating a connection of the type, creating
a repository under one, and minting a URL, so a `false` override is a real
kill-switch for new self-service credentials (existing tokens keep working until
revoked or expired; **revoke and list are deliberately never gated**). Admin
provisioning (`yucca-admin-api`, yuctl) bypasses the flag (admin authority).

## Web UI

The `Connections` dashboard page (`packages/web/src/routes/dashboard/connections/`)
lists each connection with its type and usage rollup. It's a thin SvelteKit route:
`+page.ts` loads `listConnections` + `getRepositories` via the generated client, and
`+page.svelte` renders it with `@immich/ui`.

**Restic self-serve is invisible without the flag.** The "New restic backup" button and
all restic actions render only when `data.user.features['connection-restic']` is true,
absent from the DOM otherwise, not merely disabled. The create flow (`CreateResticModal`)
calls `POST /connections/restic` and opens a result modal (`ResticResultModal`) showing the
`rest:` URL, a `restic -r … init` snippet (copy buttons), and a repository-password
reminder. Per-repository access keys are listed/revoked/re-minted in `ManageTokensModal`.

## Where things live

| Concern | Location |
|---|---|
| Type descriptor + billing floor | `packages/common/src/connections.ts` |
| Schema (`connections`, `connectionMetrics`, `resticTokens`) | `packages/yucca-api/src/schema/` |
| Connection + self-serve restic API | `packages/yucca-api/src/{controllers,services}/` |
| Web Connections page + restic modals | `packages/web/src/routes/dashboard/connections/`, `packages/web/src/lib/components/connections/` |
| Billing rollup | `packages/yucca-metrics-worker/` |
| Validity check (michael: L1/L2/introspection) | `packages/michael/internal/revocation/` |
| Introspection endpoint | `packages/yucca-api/src/controllers/introspection.controller.ts` |
| Admin provisioning | `packages/yucca-admin-api/` |

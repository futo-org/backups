# Email

Yucca sends email through [Resend](https://resend.com/). Two senders live in the yucca-api admin entrypoint: the
invite flow and admin-composed campaigns. yucca-api sends family invites (see
[families.md](families.md)) and backup notifications, and its worker sends billing emails. Anything that later needs to email a user builds on the same three
pieces.

## Architecture

| Piece | Where | Role |
|---|---|---|
| `@common/emails` | `packages/emails` | Svelte email templates (better-svelte-email, Tailwind 4) styled after the web UI's `@immich/ui` theme, prebuilt to plain JS. Exposes `render*Email(props) → { subject, htmlBody, textBody }`. |
| `EmailRepository` | `@common/server/email` | Resend HTTP client over global `fetch` (`POST /emails`, `POST /emails/batch`, ≤100 per batch). Stamps `from` and, given a tag, a `category` tag. Resend accepts or rejects a batch as a whole, so one invalid address fails its batch of up to 100; `sendBatch` reports that batch's recipients as failed and keeps the results of the others. |
| Callers | e.g. `AllowlistService` | Render a template, hand the result to `EmailRepository`, record the outcome. |

Services wire `EmailRepository` into their `providers` array like any other repository; templates
are imported as functions. The renderer never runs in the request path of the web app — emails are
rendered inside the NestJS process from the prebuilt `@common/emails` dist.

**Degraded mode:** without `RESEND_API_KEY` the repository logs and skips every send.
Environments that don't care about email keep working; nothing crashes at boot.

## Invite flow

`POST /allowlist/invite` and `POST /allowlist/invite-batch` (yucca-api admin, driven by yuctl)
email every affected entry whose `userAllowlist.inviteEmailSentAt` is still null, then stamp it on
success. Re-running an invite is therefore a safe retry that only reaches the not-yet-emailed
entries; a rejected address stays null and is retried next time. The email carries the invite code
and links to `${WEB_BASE_URL}/login/invite`.

## Campaigns (admin composer)

The admin UI (`packages/admin-web`, "Compose email") writes a Markdown message and sends it to any
union of: all users, users with a feature flag on, users with a connection type, pending allowlist
entries, picked users and arbitrary addresses. The admin entrypoint resolves the audience (deduped by
lowercased email, disabled accounts excluded unless asked), and the sender must confirm the exact
count: `POST /email/campaigns` refuses with 409 if the audience resolved differently since.

- **Rendering**: `compileMarkdownEmail` (`@common/emails`) turns Markdown into the shared layout
  once; `{{name}}`, `{{email}}` and `{{name|fallback}}` are filled per recipient afterwards. Raw
  HTML is escaped and only http(s)/mailto links survive; `[label](url "button")` renders a
  call-to-action button. `POST /email/preview` returns exactly what is sent, which is what the
  composer's live preview shows.
- **Invites**: `{{inviteCode}}` and `{{inviteUrl}}` are filled from the recipient's unused allowlist
  entry (`${WEB_BASE_URL}/login/invite?code=…`, which prefills the code), so
  `[Join the beta]({{inviteUrl}} "button")` gives each pending person their own invite button. A
  campaign using them is refused if any recipient has no unused invite (the composer offers them once
  "Pending allowlist" is selected). Each delivered invite marks its allowlist entry `invited` and
  stamps `inviteEmailSentAt`, as the invite flow does.
- **Delivery**: one `emailCampaignRecipients` row per address. Pending rows are grouped into
  persisted batches of up to 100 (`batchKey`), and each batch is sent with the Resend
  `Idempotency-Key` derived from the campaign id and `batchKey`. Resend accepts or rejects a batch as a whole. A batch
  whose outcome was never recorded (for example, the process died after Resend accepted it) is
  resent with the same key, so Resend drops the duplicate. That protection lasts only for Resend's
  24-hour idempotency window. On retry, rows Resend definitively rejected (a 4xx other than 409 or 429)
  get a fresh batch. Ambiguous failures (network errors, 5xx, 409, unreadable replies) keep their batch and key.
- **Ownership**: a dispatcher holds a database lease on the campaign (`leaseOwner`,
  `leaseExpiresAt`, 120s, renewed per batch), so only one admin-api instance sends it. A campaign
  with no live lease and no `completedAt` reports `interrupted`. `POST /email/campaigns/:id/retry`
  takes the lease, requeues the failed rows, and resumes.
- **Rate limit**: `EmailRepository` spaces every Resend request in the process at least
  `RESEND_MIN_REQUEST_INTERVAL_MS` apart (default 500, which is Resend's 2 req/s team limit). It
  retries `429` up to three times, honouring `Retry-After`.

## Backup notifications

yucca-api emails a backup's result when a client reports it (`POST /metrics/submit/:id/backup/end`).
Users configure it in the web dashboard under **Notifications** (`/dashboard/notifications`), backed by
the `/notifications/backups` API.

- **Preferences**: three switches (success, warning, failure) and a frequency. `every` emails each
  matching result; `change` emails only when a repository's result differs from its previous one, so
  a second failure in a row is silent and a success after a failure reads "working again".
  `cancelled` and `skipped` runs never email and do not count as a previous result.
- **Scope**: account defaults (`backupNotificationPreferences`, one row per user) plus optional
  per-connection overrides (`connectionBackupNotificationPreferences`) that replace the defaults
  wholesale. Without a row the registry default applies: failures only, on change
  (`DEFAULT_BACKUP_NOTIFICATIONS` in `backupNotification.service.ts`).
- **Delivery**: transactional, tagged `backup-success`/`backup-warning`/`backup-failure`. Skipped for
  disabled accounts and for addresses with a `bounced` or `complained` suppression; a marketing
  unsubscribe does not stop them. The send is not awaited by the metrics request, so a Resend outage
  or rate limit never fails or slows a client's report; an email lost to a process restart is not
  retried.

## Billing emails

The yucca-api worker sends billing emails: billing turned on, countdown reminders, failed payments,
paused backups and cancellations. They are transactional and tagged `billing-<kind>`. See
[billing.md](billing.md#emails).

When granting [individual storage](billing.md#free-storage-entitlements), staff can choose a
generic confirmation, a thank-you message or no email. The admin API sends the selected
transactional email after saving the grant, tagged `billing-storage-granted`. The staff
reason stays private. Domain grants never send email.

## Transactional vs marketing

Every campaign has a category, and the composer makes the sender pick one before it can be sent:

| | Transactional | Marketing |
|---|---|---|
| For | Account and service notices: security, outages, terms changes, data notices | News, announcements, product updates |
| Skips | Hard-bounced addresses | Unsubscribed, complained and hard-bounced addresses |
| Footer | "automated message" | Why you get it, an unsubscribe link and `EMAIL_POSTAL_ADDRESS` |
| Headers | none | `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058) |
| Resend tag | `broadcast-transactional` | `broadcast-marketing` |

Suppressions live in `emailSuppressions` (email, reason `unsubscribed`/`complained`/`bounced`,
source). They are applied twice: when the audience is resolved (so the confirmed count already
excludes them) and when each batch is formed, so someone who unsubscribes after a campaign was
scheduled, or between batches, is marked `suppressed` instead of emailed. Staff can add or lift
suppressions under admin-web → Suppressions.

**Unsubscribe flow.** The yucca-api admin and worker entrypoints sign `HMAC-SHA256(EMAIL_UNSUBSCRIBE_SECRET, email)` into a
per-recipient link to `${WEB_BASE_URL}/api/email/unsubscribe?token=…`. That URL is served by
the **yucca-api** customer API (the admin API is staff-only, recipients cannot reach it), which shares the secret:

- `POST` is the one-click unsubscribe mail clients call; it records `unsubscribed` and returns 200.
- `GET` only redirects to the `web` page `/unsubscribe`, which asks for confirmation (link scanners
  prefetch GETs) and offers resubscribing. Resubscribing clears `unsubscribed`/`complained`, never
  `bounced`.

**Resend webhook.** Point a Resend webhook for `email.bounced` and `email.complained` at
`https://<app>/api/webhooks/resend` and put its signing secret in yucca-api's
`RESEND_WEBHOOK_SECRET`. Requests are verified with Svix signatures over the raw body (5-minute
tolerance). Complaints become `complained`; permanent bounces become `bounced`; anything else is
ignored. Resend keeps its own suppression list too; this one makes the composer's counts honest and
covers addresses before they ever reach Resend.

**Clerk webhook.** yucca-api otherwise learns a user's email and name only at OIDC login. Point a
Clerk webhook for `user.updated` at `https://<app>/api/webhooks/clerk` and put its signing secret in
yucca-api's `CLERK_WEBHOOK_SECRET` (Svix-verified like Resend's). The user is matched on
`users.sub` = Clerk user id, falling back to the Clerk `external_id` (the pre-migration Zitadel sub
for users not yet remapped). The primary email replaces `users.email`; a non-empty first + last
name replaces `users.name`. Suppressions keyed on the old address are left alone.

Whether existing users count as opted in to marketing is a policy call (it differs by
jurisdiction), not something this code decides; it only guarantees every marketing email can be
refused with one click and stays refused.

## Drafts and scheduling

A campaign moves through `stage` = `draft` → `scheduled` → `dispatched`.

- **Drafts** (`POST /email/drafts`, `PUT /email/campaigns/:id`) store the content, category and
  audience but no recipients; any field may be incomplete. The composer edits them at
  `/email/compose?draft=<id>`.
- **Sending a draft** (`POST /email/campaigns/:id/send`) or creating a campaign directly takes the
  confirmed recipient count and an optional `scheduledAt`. Recipients are resolved and stored at
  that moment, so the count confirmed is the list that will be sent to (minus later suppressions).
- **Scheduled** campaigns are picked up by the yucca-api worker every 30 seconds. It takes the same
  database lease as a manual send, so one instance dispatches each campaign. `POST /email/campaigns/:id/unschedule`
  returns a campaign to drafts and drops its recipient list; `DELETE /email/campaigns/:id` removes a
  draft or a scheduled campaign that has not started.

## Configuration

| Env var | Meaning | Default |
|---|---|---|
| `RESEND_API_KEY` | Resend API key, `sending_access` for the from-address domain (secret) | unset → log-and-skip |
| `RESEND_API_URL` | Resend endpoint; dev points it at the mock | `https://api.resend.com` |
| `EMAIL_FROM_ADDRESS` | `From` header | `FUTO Backups <noreply@backups.futo.cloud>` |
| `RESEND_MIN_REQUEST_INTERVAL_MS` | Minimum spacing between Resend requests in one process | `500` |
| `WEB_BASE_URL` | Base for links in emails, including unsubscribe links (yucca-api admin and worker) | `http://localhost:5173` |
| `EMAIL_UNSUBSCRIBE_SECRET` | HMAC key for unsubscribe links; read by every yucca-api role (secret) | unset → marketing sends refused, unsubscribe endpoints 404 |
| `EMAIL_POSTAL_ADDRESS` | Postal address in the marketing footer (yucca-api admin and worker) | unset → omitted |
| `RESEND_WEBHOOK_SECRET` | `whsec_…` signing secret of the Resend webhook (yucca-api, secret) | unset → webhook 404 |
| `CLERK_WEBHOOK_SECRET` | `whsec_…` signing secret of the Clerk `user.updated` webhook (yucca-api, secret) | unset → webhook 404 |

The boundary rule from [feature-flags.md](feature-flags.md) applies: these are deployment config
(env/Secret/cluster-settings), not feature flags. In staging/prod the token rides in the
TF-provisioned `yucca-admin-api` Secret; the from-address and `WEB_BASE_URL` come from the base
HelmRelease + cluster-settings.

## Local dev

Nothing leaves the machine. The app speaks the real Resend wire protocol to an in-repo mock,
which delivers into a [Mailpit](https://mailpit.axllent.org/) inbox:

- **compose (`mise dev`)**: `mock-resend-provider` on `localhost:8093`, Mailpit UI on
  `http://localhost:8025`. The yucca-api dev env defaults point at the mock.
- **k3d/Tilt**: `yucca-mock-resend` + `yucca-mailpit` (dev-only HelmReleases under
  `kubernetes/apps/dev/local`), same ports via the Tilt port-forwards.
- **e2e/tests**: assert through Mailpit's REST API (`GET /api/v1/messages`, search, message body);
  unit/integration tests mock or override `EmailRepository` instead.

To send *real* email from a dev machine, set `RESEND_API_URL` + `RESEND_API_KEY` in
`.env` (see `.env.example`).

## Adding a template

1. Add `packages/emails/src/emails/<name>.svelte` (compose with `src/lib/layout.svelte` and
   `@better-svelte-email/components`; Tailwind classes only — the renderer inlines them).
2. Export a typed `render<Name>Email()` from `packages/emails/src/index.ts`.
3. Preview while iterating: `pnpm --filter @common/emails preview`.
4. Call it from a service and pass the result to `EmailRepository.send`/`sendBatch` with a `tag`.

Email HTML is its own dialect: no CSS variables, no `oklch()`, table-friendly markup — which is
why `src/theme.ts` mirrors the `@immich/ui` palette as literal hex and templates never import web
components directly.

# Webhooks

User-configured HTTP callbacks for backup events, signed per [Standard Webhooks](https://www.standardwebhooks.com).
End-user documentation: `packages/docs/src/routes/guides/webhooks/+page.md`.

## Flow

```
yucca-api (api)                     postgres                          yucca-api (worker)
submitBackupStart/End ──enqueue──▶ webhookDeliveries (pending) ◀──claim── WebhookDeliveryService (every 5s)
BackupOverdueService  ──enqueue──▶        ▲                                 │ sign + POST
POST /:id/test ── sends inline, records ──┘                                 ▼
                                                                    user endpoint
```

- `webhookEndpoints`: one row per URL (max 10 per user), subscribed `eventTypes`, `whsec_` secret, and a
  `previousSecret` honoured for 24h after a rotation (requests carry both signatures).
- `webhookDeliveries`: the outbox and the user-visible delivery log. One row per (event, endpoint); `messageId`
  is the `webhook-id` header and is stable across retries.
- Events are enqueued with a single `INSERT … SELECT` over the user's enabled, subscribed endpoints, so a user
  without webhooks costs one indexed `EXISTS` per backup start/end.
- `backup.overdue` fires when `BackupOverdueService` marks a repository overdue (once per episode, independent of
  the email preference); `backup.recovered` fires when a successful backup clears that episode.

## Delivery

- The worker claims due rows with `FOR UPDATE SKIP LOCKED`, leasing them for 2 minutes, so several worker
  replicas are safe and a crashed attempt is retried after the lease.
- Retries after 5s, 5m, 30m, 2h, 5h, 10h, 10h (8 attempts), then `failed`.
- An endpoint whose deliveries keep failing for 5 days (`failingSince`) is disabled with reason `failing` and its
  pending deliveries are abandoned. A success (including a test event) clears `failingSince`, and a failure more than
  11h after the previous one (`lastFailedAt`) starts a new streak.
- Finished deliveries older than 30 days are pruned daily.

## SSRF guard

User URLs are fetched from inside the cluster, so `WebhookSenderRepository`:

- accepts `https` only, without credentials;
- resolves DNS itself and connects only to addresses outside loopback, private, link-local, CGNAT, multicast,
  documentation and other reserved ranges (`src/utils/webhookUrl.ts`). The check runs in the socket's `lookup`,
  so the address checked is the address connected to (no DNS rebinding);
- never follows redirects, times out after 15s and keeps at most 2 KiB of the response.

`WEBHOOK_ALLOW_PRIVATE_NETWORKS=true` lifts the address check and allows plain `http`, for local development and
the integration tests (`.mise/tasks/env` sets it). It must stay unset in production.

The yucca-api worker (deliveries) and api (test events) need egress to the public internet on any port.

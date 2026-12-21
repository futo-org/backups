---
title: Webhooks
description: Send backup events to your own automation or monitoring as signed JSON
order: 9
---

A **webhook** sends an HTTPS request to a URL you choose whenever something happens to a backup: it starts, succeeds, finishes with warnings, fails, is missed or recovers. Use it to feed Home Assistant, a chat bot, an uptime monitor or your own scripts. Requests follow the [Standard Webhooks](https://www.standardwebhooks.com) specification, so any of its libraries can verify them.

Webhooks cover every backup of every connection on your account. They are separate from email notifications: you can use either, or both.

## Add a webhook

1. Open your dashboard at [backups.futo.cloud](https://backups.futo.cloud) and go to **Notifications**.
2. Under **Webhooks**, select **Add webhook**.
3. Enter the **Endpoint URL**. It must use `https` and point to a public address.
4. Choose the **Events** to send. Every event except started backups is selected by default.
5. Copy the **signing secret**. **It is shown only once.** If you lose it, select **Rotate secret** from the webhook's menu.

Select the webhook to open its delivery log, then **Send test event** to check your receiver. A test sends a `webhook.test` event right away and shows the response.

An account can have up to 10 webhooks.

## Events

| Event              | When                                                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backup.started`   | A backup began                                                                                                                                                                |
| `backup.succeeded` | A backup finished and saved every file                                                                                                                                        |
| `backup.warning`   | A backup finished but skipped some files                                                                                                                                      |
| `backup.failed`    | A backup failed and saved nothing new                                                                                                                                         |
| `backup.overdue`   | No backup succeeded by the time the app's schedule expected one, plus the wait you set for missed backups. Sent once per overdue episode, until a successful backup clears it |
| `backup.recovered` | A backup succeeded after a `backup.overdue`                                                                                                                                   |
| `webhook.test`     | You selected **Send test event**                                                                                                                                              |

Missed backups are detected only for apps that report their backup schedule.

## Payload

Each request is a `POST` with a JSON body:

```json
{
  "type": "backup.failed",
  "timestamp": "2026-12-20T03:12:45.120Z",
  "data": {
    "repository": { "id": "8f1c…", "name": "Photos" },
    "connection": { "id": "2b7e…", "name": "Immich", "type": "immich" },
    "status": "failed",
    "previousStatus": "complete",
    "finishedAt": "2026-12-20T03:12:45.120Z",
    "durationMs": 754000
  }
}
```

For backup events, `data` always holds the `repository` and `connection`. A `webhook.test` event holds only `endpointId`. The other fields depend on the event:

| Event                                                 | Fields                                                                               |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `backup.started`                                      | `startedAt`                                                                          |
| `backup.succeeded`, `backup.warning`, `backup.failed` | `status`, `previousStatus` (`null` for the first backup), `finishedAt`, `durationMs` |
| `backup.overdue`                                      | `overdueSince`, `lastSuccessfulBackup`, `cause`                                      |
| `backup.recovered`                                    | `overdueSince`, `recoveredAt`                                                        |

`cause` is an object whose `kind` says what went wrong, for example `{"kind": "failing", "failures": 2}`. `kind` is one of `silent` (the app has not reported since `lastSeen`), `running` (a backup started at `startedAt` is still going), `failing` (with the number of `failures`), `cancelled` or `skipped` (with the number of `skips`).

## Verify requests

Every request carries three headers:

| Header              | Content                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `webhook-id`        | A unique message id, the same on every retry. Use it to ignore duplicates                    |
| `webhook-timestamp` | When the request was sent, in Unix seconds                                                   |
| `webhook-signature` | `v1,` followed by a base64 HMAC-SHA256 signature. Several signatures are separated by spaces |

Check the signature before trusting a request, and reject timestamps more than a few minutes old. With the [`standardwebhooks`](https://www.npmjs.com/package/standardwebhooks) package for Node.js:

```js
import { Webhook } from 'standardwebhooks';

const webhook = new Webhook(process.env.FUTO_BACKUPS_WEBHOOK_SECRET.replace(/^whsec_/, ''));

// rawBody must be the exact bytes received, before any JSON parsing
const event = webhook.verify(rawBody, request.headers);
```

Libraries for Python, Go, Ruby, PHP, Rust and more are listed on [standardwebhooks.com](https://www.standardwebhooks.com).

To verify by hand, compute an HMAC-SHA256 of `<webhook-id>.<webhook-timestamp>.<body>` keyed with the base64-decoded part of the secret after `whsec_`, and compare its base64 encoding with each `v1,` signature.

## Responses and retries

Reply with any `2xx` status within 15 seconds. Other statuses, timeouts and connection errors count as failures. Redirects are not followed.

A failed backup-event delivery is retried after 5 seconds, 5 minutes, 30 minutes, 2 hours, 5 hours, 10 hours and 10 hours: 8 attempts over about a day. If deliveries to a webhook keep failing for 5 days without a success, the webhook is disabled and its pending deliveries are dropped. A successful test event resets this. Fix the receiver, then select **Resume** from the webhook's menu. Test events are sent once and never retried; send another to try again.

The delivery log keeps each request's payload, attempts, response status and the start of the response body for 30 days.

## Rotate the secret

Select **Rotate secret** from the webhook's menu to get a new secret. For 24 hours, requests are signed with both the old and the new secret, so a receiver using either keeps working while you update it.

Select **Pause** to stop sending events without deleting the webhook. Events that happen while it is paused are not sent later.

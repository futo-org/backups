---
title: Getting help
description: How to reach the FUTO Backups team during the beta, and what to include when you report a problem
order: 4
---

Support for the beta runs through Discord, in the **FUTO Backups** channels on the [Immich Discord](https://discord.immich.app).

## Channels

| Channel | What it is for |
| --- | --- |
| `#backups-support` | Opening a support ticket. The pinned message carries the button that starts one |
| `#backups-general` | General FUTO Backups chat |
| `#backups-customer` | Chat for people with a FUTO Backups account |

## Opening a ticket

Support tickets are private threads, so you can share details without posting them to the whole server.

1. Go to `#backups-support` and select **Get support** on the pinned message.
2. The first time you do this, the bot sends you a one-time link to connect your Discord account to your FUTO Backups account. Follow it, sign in and confirm. You only do this once.
3. Describe your issue in the box the bot shows you.
4. The bot opens a private thread with you and the support team, seeded with your description.

Keep the conversation in that thread. It stays private to you and the team.

## Requesting a larger restic import

If you have access to **Copy from B2 or S3**, the default limit is **10 TB per import** across all selected repositories. To request more, open a private ticket as described above. Include the total size and the limit you need in whole TB. Keep your bucket keys, restic password and repository URL private.

After approval, return to the selection and check the limit again. If the scan has expired, scan the bucket again. Billing verification still applies.

## What to include

The more of this you can give, the faster a ticket moves:

- Whether you are using **Immich**, the **standalone container**, the **Mac app** or the **Windows app**, and which version or image tag.
- What you expected to happen and what happened instead.
- The name of the backup involved, and roughly when it ran.
- Anything from the backup's own log. In the app, open the backup and look under **Recent backup attempts** for the failed run.

> [!TIP]
> If a backup failed, say whether it has ever succeeded. "It has never worked" and "it worked until Tuesday" lead to very different first questions.

## Reporting a bug

If you are confident something is a bug rather than a configuration problem, an issue on the [backups repository](https://github.com/futo-org/backups/issues) is welcome too. Support tickets are still the fastest route during the beta, because the team can look at your account alongside the report.

## Before you write in

The [frequently asked questions](/help/faq) answer the questions people ask most, and the [troubleshooting page](/help/troubleshooting) covers the problems that come up most often, including a backup that will not start, a machine that will not connect to your account and what to do about a lost recovery key.

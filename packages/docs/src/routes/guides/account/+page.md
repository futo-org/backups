---
title: Your account and storage
description: What the web dashboard shows, how connections work, and what storage costs during the beta
order: 5
---

[backups.futo.cloud](https://backups.futo.cloud) is where you see everything backing up to your account. The backups themselves are set up and run on your own machines, not here.

## Dashboard

Until your first backup finishes, **Get started** at the top lists the four setup steps: update Immich to v4 or later, turn on backups in Immich, connect your FUTO account, and start your first backup. Steps tick off on their own as your server connects and backs up, and the list goes away once your first backup has finished.

**Your Backups** summarises how your backups are doing, with a bar splitting them into successful, with warnings, failed and never run. **Recent backups** lists the last few runs with their size.

The four figures across the middle are:

| Figure | What it means |
| --- | --- |
| Average of each backup's last run | The average duration of the most recent run of each backup |
| Last runs combined | Those same durations added together |
| Billable storage | How much storage you are billed for, measured on our side |
| Current Usage | Your estimated bill for the current period, including usage carried over from earlier periods, or until when your storage is free |

Billable storage covers every backup stored on FUTO Backups, across all your connections, and updates every few minutes. It can be higher than the sizes listed for each backup, because small files are counted at a minimum size (see below).

**About your backups** at the bottom repeats the essentials: where your data is stored, that it is end-to-end encrypted with your recovery key, and what the beta means for your data.

## Backups

**Backups** lists every backup on your account with its size and last result.

This page is deliberately read-only apart from deleting. Creating backups, choosing folders, running them and restoring all happen in the app on the machine itself, because that is where your files and your encryption key are.

## Connections

A **connection** is one thing that backs up to your account. An Immich server is a connection. A machine running the standalone container is another. One account can have as many as you like, and each is listed with how many backups it holds and how much storage it uses.

Connections appear on their own when you connect a machine. A Mac or PC is named after the machine. An Immich server or standalone container is named after the external address you configured, or, without one, after its type and a short identifier such as `standalone-7c9e6679`, which you can rename. Connecting the same machine again reuses the connection rather than making a second one, even after the container is recreated. There is nothing to create or configure here.

## What it costs

You pay for the storage you actually use, and there is no quota. The [pricing page](https://backups.futo.cloud/pricing) shows the current price and estimates your monthly cost for a given size. **Current Usage** on the dashboard shows whether your storage is charged yet: until when it is free or, once it is charged, your estimated bill for the current period, including usage carried over from earlier periods.

Storage is billed by the day. Each UTC day, the most you stored at any point that day counts for 1/N of a month, where N is the number of days in the billing month that day falls in, counted from your renewal date even in a month you are only subscribed for part of. Keeping the same amount of storage for a whole billing month therefore costs the list price, give or take the rounding of each day's share, whether it has 28, 29, 30 or 31 days.

One detail worth knowing: for the standalone app, each stored object counts as at least 1 MB. Immich backups are counted at their real size. Very small files therefore look larger in the billed figure than they are on disk.

## Where your data is stored

Backups are stored on FUTO's own hardware in Falkenstein, Germany. There is no region to choose.

Your files are encrypted on your machine before they are uploaded, using a key that stays with you. See [your recovery key](/guides/recovery-key).

## Signing out

**Logout** is in the top right. Signing out of the website does not affect your machines; they stay connected and keep backing up.

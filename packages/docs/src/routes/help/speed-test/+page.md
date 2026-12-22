---
title: Test your connection speed
description: Measure how fast this machine can upload to and download from FUTO Backups
order: 5
---

The speed test shows how fast your connection to FUTO Backups is. Use it to find out if a slow backup is caused by your internet connection.

## Run a test

- **Immich and standalone:** go to **Settings**, then **Bandwidth**, and select **Test connection speed**.
- **Windows and Linux:** open **Settings**, find **Test connection speed** under **Bandwidth**, and select **Start Test**.
- **Mac:** open **Settings**, find **Connection speed**, and select **Start Test**.
- **Linux server:** run `sudo futo-backups-cli speed-test`.

One person tests at a time, so you may have to wait. The app shows your place in the queue. The test itself takes about a minute.

You can't test while a backup or restore is running. If one starts while you wait, the test is cancelled.

## Read the results

The test measures upload first, then download. It repeats each one with more connections open at the same time, because some lines are only fast with many connections.

- **Upload** limits how fast you can back up.
- **Download** limits how fast you can restore.
- **10+ Gbps** means you reached the limit of the test. Your connection may be faster.
- **Latency** is how long an answer from FUTO Backups takes. It is higher the further away you are.
- **Jitter** is how much the latency varies. A high number often points to weak Wi-Fi or a busy line.
- **Latency while uploading or downloading** is how long an answer takes while the test fills your connection. If it is much higher than the normal latency, video calls and games can stutter while a backup or restore runs.

The test doesn't change your settings.

## Why backups can be slower

The test only sends data. A backup also has to find, read and encrypt your files, so a slow disk or a busy processor can hold it back. An upload limit also slows down backups, but the test ignores it.

If the test is much faster than your backups, [ask for help](/help/support). We can see your saved results.

## Data use

The faster your connection, the more data a test uses:

| Connection | Data used |
|---|---|
| 20 Mbps | About 0.1 GB |
| 100 Mbps | About 0.6 GB |
| 1 Gbps | About 6 GB |

FUTO Backups also runs one short test by itself after you set it up or update to a version that has the test. It uses about 0.15 GB on a 100 Mbps connection. It stops at 1 Gbps, where it uses about 1.6 GB. It doesn't run if you have set an upload limit. The Windows, Mac and Linux apps also skip it on a metered connection.

## Share your result

Select **Share** on a finished test to save or copy an image of it. On a Linux server, add `--image speed.png` to the command. The image shows your speeds, latency, jitter and the date. It has no account name, location or internet provider on it.

## What we keep

We save your newest 20 results to your account, and always the latest one from each app. A result includes the app and system that ran the test and the IP address it came from. The address tells us your country and internet provider, so we can see where connections to FUTO Backups are slow. We look those up on our own servers. FUTO support can see your results when you ask for help.

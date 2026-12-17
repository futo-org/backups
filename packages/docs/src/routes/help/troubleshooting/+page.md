---
title: Troubleshooting
description: What the common errors mean and what to do about them
order: 2
---

## Setup and sign-in

**"Login was cancelled or timed out."**
The usual cause is closing the popup or letting it sit too long. Select **Try again**. If it keeps happening, check that you can sign in at [backups.futo.cloud](https://backups.futo.cloud).

**"That account does not own this instance. Log in with the account it was connected with."**
This machine was connected using a different account. Sign in with that one.

**"This instance is not connected to a FUTO Backups account yet."**
Setup did not finish. Run through **Connect account** again.

**"Could not reach FUTO Backups. Check your connection."**
The machine cannot reach our servers. Check its internet connection, DNS and any firewall or proxy in the way.

**"Something went wrong. We ran into an error setting up backups"**
The app failed to start properly. Check the container logs. Note that Docker may still report the container as healthy, because the health check only tests that the web server answers.

## Backups

**A backup fails immediately with "Task already running!"**
One backup at a time per backup job. Wait for the running one to finish. This also happens when a scheduled run starts while the previous one is still going, in which case that run is recorded as failed and the next one will be fine.

**A scheduled backup did not run.**
Schedules have no catch-up. If the machine was off or the container was not running when the schedule was due, that run is skipped rather than run late. Also check the schedule is not paused, and that the standalone container runs schedules in its own [time zone](/getting-started/standalone#time-zone), which is UTC unless you set `TZ`.

**A backup finished with warnings because files couldn't be read.**
The app runs as user and group `1000` inside the container, and that user cannot open the files listed under **files couldn't be read**. Open the warning to see which ones. Either set [`PUID` and `PGID`](/getting-started/standalone#file-permissions) to the owner of your files, or [exclude](/guides/backups#leaving-things-out) the folders you do not need. Caches of other backup tools are skipped automatically.

**The folder I want is not in the file picker.**
The app can only see paths mounted into the container. Add another `-v` mount and restart it. See [what to mount](/getting-started/standalone#what-to-mount).

**A backup is listed as "Unknown".**
That is a backup found on storage that this machine has not imported yet. Use **Import** on it. See [backups made by another machine](/guides/backups#backups-made-by-another-machine).

**"Can't access, is your recovery key correct?" or "Can't read repository."**
The app cannot decrypt that backup, which nearly always means the recovery key on this machine is not the one that created it. Import the correct key. See [your recovery key](/guides/recovery-key).

**Every backup of a network share takes as long as the first one.**
On SMB this usually means the share contains the same folder twice, for example a cloned dataset or a followed symlink, which makes every file look new on each run. See [known issues with SMB and NFS](/help/network-shares).

### Backups do not run after a restart

On Linux, FUTO Backups needs to be running in your desktop session to make scheduled backups. If **Open at login** is on but your desktop does not launch XDG autostart entries, add `futo-backups --background` to your desktop's startup applications. If your session uses a shell startup script, add `futo-backups --background &` so the script can continue while FUTO Backups runs.

Sign out and back in, then check that FUTO Backups is running. You can also open the app manually after signing in to resume scheduled backups.

## Restoring

**A restore fails with a permissions error.**
If you mounted the folder read-only with `:ro`, files cannot be written back to it. Restore to a different folder, or remove `:ro` from the mount and restart the container.

**I want one file back, not all of them.**
In the restore window, choose **Select files instead** and pick just what you need. There is no per-file download from the website.

**I started a restore by mistake.**
There is no cancel button for a running restore yet. Let it finish, then restore the correct version over the top.

## Things that look broken but are not finished

The beta ships some interface that is not wired up yet. If you find these, they are known:

- **Current Usage** on the dashboard always shows a dash rather than a figure.
- **Setup on Immich** on the dashboard does nothing when clicked.
- Setup wording sometimes mentions Immich and a subscription even in the standalone app.

## Still stuck

Open a support ticket in Discord. [Getting help](/help/support) explains how and what to include.

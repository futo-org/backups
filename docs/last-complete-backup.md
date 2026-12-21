# Last complete backup

The latest attempt tells you what the app is doing or how it stopped. The last complete time tells you when a backup last finished without reporting missing source data. It does not certify that a restore was tested.

- An initial failure, an interrupted run, a cancellation or a read warning does not set a success time. Another attempt, including a scheduled retry, leaves the previous time alone.
- Cleanup runs separately. A maintenance problem after a complete backup does not invalidate the backup. When an older client sends only a warning with no distinction between maintenance and unreadable files, the server conservatively keeps the earlier complete time.
- Cloud clients report a status on completion. The cloud database rebuilds the previous timestamp from complete events and uses it for overdue notifications. A warning alone can no longer clear a missed-backup notification.
- Standalone uses the persisted completed backup jobs. A later prune or restore does not count. Desktop clients keep a timestamp in their settings for the selected repository and remember it when switching servers.
- A repository with no reliable history says that no complete backup is recorded. A snapshot alone cannot establish whether the original run reported unreadable files.

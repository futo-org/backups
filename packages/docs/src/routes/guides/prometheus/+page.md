---
title: Monitoring with Prometheus
description: Scrape the status, size and storage of your backups into Prometheus, Grafana or anything that reads Prometheus metrics
order: 9
---

Your account exposes the state of every backup and connection as [Prometheus](https://prometheus.io/) metrics, so you can graph them in Grafana and alert when a backup fails or stops running.

## Create a token

1. On [backups.futo.cloud](https://backups.futo.cloud), open **API tokens** and select **Create API token**.
2. Give it a **Name**, such as `prometheus`.
3. Set **Backup reports** to **Read**, and leave everything else at no access.
4. Pick an **Expiration**, then select **Create** and copy the token. **It is shown only once.**

A token with only **Backup reports: Read** can read these metrics and nothing else.

## Scrape it

```yaml
scrape_configs:
  - job_name: futo-backups
    scheme: https
    metrics_path: /api/metrics/prometheus
    scrape_interval: 5m
    authorization:
      credentials: fbt_...
    static_configs:
      - targets: ['backups.futo.cloud']
```

Backups report a few times a day at most and storage is measured every five minutes, so scraping more often than every five minutes only repeats the same values.

To check a token by hand:

```bash
curl https://backups.futo.cloud/api/metrics/prometheus -H 'Authorization: Bearer fbt_...'
```

## Metrics

Every repository metric carries `repository_id`, `repository` (its name) and `connection_id`. Every connection metric carries `connection_id`, `connection` (its name) and `connection_type`. Timestamps are Unix seconds. A metric is left out until there is a value for it, for example before a repository's first backup.

| Metric | What it is |
| --- | --- |
| `futo_backups_repository_info` | Always 1; adds `connection_type` and `write_once` |
| `futo_backups_repository_size_bytes` | Size the backup client last reported |
| `futo_backups_repository_stored_bytes` | Bytes the repository occupies in storage |
| `futo_backups_repository_stored_objects` | Objects the repository holds in storage |
| `futo_backups_repository_last_backup_start_timestamp_seconds` | When the last backup started |
| `futo_backups_repository_last_backup_timestamp_seconds` | When the last backup finished |
| `futo_backups_repository_last_successful_backup_timestamp_seconds` | When the last successful backup finished |
| `futo_backups_repository_last_backup_duration_seconds` | How long the last backup took |
| `futo_backups_repository_last_backup_status` | 1 for the `status` of the last backup, 0 for the others |
| `futo_backups_repository_schedule_paused` | 1 when the backup's schedule is paused |
| `futo_backups_repository_overdue` | 1 when a scheduled backup is overdue |
| `futo_backups_repository_overdue_since_timestamp_seconds` | When the overdue backup was due |
| `futo_backups_connection_repositories` | Repositories on the connection |
| `futo_backups_connection_stored_bytes` | Bytes the connection occupies in storage |
| `futo_backups_connection_stored_objects` | Objects the connection holds in storage |
| `futo_backups_connection_billable_bytes` | Bytes the connection is billed for, after the minimum object size |
| `futo_backups_connection_last_seen_timestamp_seconds` | When the connection last reached FUTO Backups |

## Example alerts

```yaml
groups:
  - name: futo-backups
    rules:
      - alert: BackupFailed
        expr: futo_backups_repository_last_backup_status{status="failed"} == 1
      - alert: BackupOverdue
        expr: futo_backups_repository_overdue == 1
      - alert: NoSuccessfulBackupIn2Days
        expr: time() - futo_backups_repository_last_successful_backup_timestamp_seconds > 2 * 86400
```

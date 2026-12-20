package metrics

import (
	"strconv"
	"time"

	"prometheus-exporter/internal/exposition"
	"prometheus-exporter/internal/store"
)

const prefix = "futo_backups_"

type Repository = store.Repository
type Connection = store.Connection

func count(v *int64) (float64, bool) {
	if v == nil {
		return 0, false
	}
	return float64(*v), true
}

func seconds(t *time.Time) (float64, bool) {
	if t == nil {
		return 0, false
	}
	return float64(t.UnixMilli()) / 1000, true
}

func flag(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

func repositoryLabels(r Repository) []exposition.Label {
	return []exposition.Label{
		{Name: "repository_id", Value: r.ID},
		{Name: "repository", Value: r.Name},
		{Name: "connection_id", Value: r.ConnectionID},
	}
}

func repositoryInfoLabels(r Repository) []exposition.Label {
	return append(repositoryLabels(r),
		exposition.Label{Name: "connection_type", Value: r.ConnectionType},
		exposition.Label{Name: "write_once", Value: strconv.FormatBool(r.WriteOnce)},
	)
}

func connectionLabels(c Connection) []exposition.Label {
	return []exposition.Label{
		{Name: "connection_id", Value: c.ID},
		{Name: "connection", Value: c.Name},
		{Name: "connection_type", Value: c.Type},
	}
}

func gauge[T any](name, help string, rows []T, labels func(T) []exposition.Label, sample func(T) (float64, bool)) exposition.Gauge {
	g := exposition.Gauge{Name: prefix + name, Help: help}
	for _, row := range rows {
		if v, ok := sample(row); ok {
			g.Samples = append(g.Samples, exposition.Sample{Labels: labels(row), Value: v})
		}
	}
	return g
}

func Build(repositories []Repository, connections []Connection, statuses []string) []exposition.Gauge {
	return append(repositoryGauges(repositories, statuses), connectionGauges(connections)...)
}

func repositoryGauges(rs []Repository, statuses []string) []exposition.Gauge {
	return []exposition.Gauge{
		gauge("repository_info", "Backup repository details, always 1", rs, repositoryInfoLabels,
			func(Repository) (float64, bool) { return 1, true }),
		gauge("repository_size_bytes", "Repository size reported by the backup client", rs, repositoryLabels,
			func(r Repository) (float64, bool) { return count(r.SizeBytes) }),
		gauge("repository_stored_bytes", "Bytes the repository occupies in storage", rs, repositoryLabels,
			func(r Repository) (float64, bool) { return count(r.StoredBytes) }),
		gauge("repository_stored_objects", "Objects the repository holds in storage", rs, repositoryLabels,
			func(r Repository) (float64, bool) { return count(r.StoredObjects) }),
		gauge("repository_last_backup_start_timestamp_seconds", "When the last backup started", rs, repositoryLabels,
			func(r Repository) (float64, bool) { return seconds(r.LastStarted) }),
		gauge("repository_last_backup_timestamp_seconds", "When the last backup finished", rs, repositoryLabels,
			func(r Repository) (float64, bool) { return seconds(r.LastBackup) }),
		gauge("repository_last_successful_backup_timestamp_seconds", "When the last successful backup finished", rs, repositoryLabels,
			func(r Repository) (float64, bool) { return seconds(r.LastSuccessfulBackup) }),
		gauge("repository_last_backup_duration_seconds", "How long the last backup took", rs, repositoryLabels,
			func(r Repository) (float64, bool) {
				ms, ok := count(r.LastBackupDurationMS)
				return ms / 1000, ok
			}),
		lastBackupStatus(rs, statuses),
		gauge("repository_schedule_paused", "Whether the backup schedule is paused", rs, repositoryLabels,
			func(r Repository) (float64, bool) {
				if r.SchedulePaused == nil {
					return 0, false
				}
				return flag(*r.SchedulePaused), true
			}),
		gauge("repository_overdue", "Whether a scheduled backup is overdue", rs, repositoryLabels,
			func(r Repository) (float64, bool) { return flag(r.OverdueSince != nil), r.SchedulePaused != nil }),
		gauge("repository_overdue_since_timestamp_seconds", "When the overdue backup was due", rs, repositoryLabels,
			func(r Repository) (float64, bool) { return seconds(r.OverdueSince) }),
	}
}

func lastBackupStatus(rs []Repository, statuses []string) exposition.Gauge {
	g := exposition.Gauge{
		Name: prefix + "repository_last_backup_status",
		Help: "Status of the last backup: 1 for its status, 0 for the others",
	}
	for _, r := range rs {
		if r.LastBackupStatus == nil {
			continue
		}
		for _, status := range statuses {
			g.Samples = append(g.Samples, exposition.Sample{
				Labels: append(repositoryLabels(r), exposition.Label{Name: "status", Value: status}),
				Value:  flag(status == *r.LastBackupStatus),
			})
		}
	}
	return g
}

func connectionGauges(cs []Connection) []exposition.Gauge {
	return []exposition.Gauge{
		gauge("connection_repositories", "Repositories on the connection", cs, connectionLabels,
			func(c Connection) (float64, bool) { return float64(c.RepositoryCount), true }),
		gauge("connection_stored_bytes", "Bytes the connection occupies in storage", cs, connectionLabels,
			func(c Connection) (float64, bool) { return count(c.StoredBytes) }),
		gauge("connection_stored_objects", "Objects the connection holds in storage", cs, connectionLabels,
			func(c Connection) (float64, bool) { return count(c.StoredObjects) }),
		gauge("connection_billable_bytes", "Bytes the connection is billed for, after the minimum object size", cs, connectionLabels,
			func(c Connection) (float64, bool) { return count(c.BillableBytes) }),
		gauge("connection_last_seen_timestamp_seconds", "When the connection last reached FUTO Backups", cs, connectionLabels,
			func(c Connection) (float64, bool) { return seconds(c.LastSeenAt) }),
	}
}

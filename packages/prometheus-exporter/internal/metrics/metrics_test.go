package metrics

import (
	"strings"
	"testing"
	"time"

	"prometheus-exporter/internal/exposition"
)

func ptr[T any](v T) *T { return &v }

func render(t *testing.T, rs []Repository, cs []Connection) string {
	t.Helper()
	var b strings.Builder
	if err := exposition.Write(&b, Build(rs, cs, []string{"complete", "failed"})); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

func TestBuildReportsRepositoriesAndConnections(t *testing.T) {
	finished := time.Date(2026, 12, 20, 0, 0, 0, 500_000_000, time.UTC)
	out := render(t,
		[]Repository{{
			ID: "r1", Name: "Photos", ConnectionID: "c1", ConnectionType: "immich",
			SizeBytes: ptr[int64](4096), LastBackup: &finished, LastBackupStatus: ptr("complete"),
			LastBackupDurationMS: ptr[int64](1500), StoredBytes: ptr[int64](8192),
			SchedulePaused: ptr(false),
		}},
		[]Connection{{ID: "c1", Name: "Immich", Type: "immich", RepositoryCount: 1, BillableBytes: ptr[int64](16384)}},
	)

	labels := `repository_id="r1",repository="Photos",connection_id="c1"`
	for _, line := range []string{
		`futo_backups_repository_info{` + labels + `,connection_type="immich",write_once="false"} 1`,
		`futo_backups_repository_size_bytes{` + labels + `} 4096`,
		`futo_backups_repository_stored_bytes{` + labels + `} 8192`,
		`futo_backups_repository_last_backup_timestamp_seconds{` + labels + `} 1797724800.5`,
		`futo_backups_repository_last_backup_duration_seconds{` + labels + `} 1.5`,
		`futo_backups_repository_last_backup_status{` + labels + `,status="complete"} 1`,
		`futo_backups_repository_last_backup_status{` + labels + `,status="failed"} 0`,
		`futo_backups_repository_schedule_paused{` + labels + `} 0`,
		`futo_backups_repository_overdue{` + labels + `} 0`,
		`futo_backups_connection_repositories{connection_id="c1",connection="Immich",connection_type="immich"} 1`,
		`futo_backups_connection_billable_bytes{connection_id="c1",connection="Immich",connection_type="immich"} 16384`,
	} {
		if !strings.Contains(out, line+"\n") {
			t.Errorf("missing %s", line)
		}
	}
}

func TestBuildOmitsValuesNotReportedYet(t *testing.T) {
	out := render(t, []Repository{{ID: "r1", Name: "New", ConnectionID: "c1"}}, []Connection{{ID: "c1"}})

	if !strings.Contains(out, `futo_backups_repository_info{repository_id="r1"`) {
		t.Error("a new repository should still have its info series")
	}
	for _, name := range []string{
		"futo_backups_repository_size_bytes{",
		"futo_backups_repository_last_backup_status{",
		"futo_backups_repository_last_backup_timestamp_seconds{",
		"futo_backups_repository_schedule_paused{",
		"futo_backups_repository_overdue{",
		"futo_backups_connection_billable_bytes{",
	} {
		if strings.Contains(out, name) {
			t.Errorf("unexpected %s", name)
		}
	}
}

func TestBuildMarksOverdueSchedules(t *testing.T) {
	due := time.Date(2026, 12, 19, 3, 0, 0, 0, time.UTC)
	out := render(t, []Repository{{ID: "r1", Name: "N", ConnectionID: "c1", SchedulePaused: ptr(false), OverdueSince: &due}}, nil)

	labels := `repository_id="r1",repository="N",connection_id="c1"`
	for _, line := range []string{
		`futo_backups_repository_overdue{` + labels + `} 1`,
		`futo_backups_repository_overdue_since_timestamp_seconds{` + labels + `} 1797649200`,
	} {
		if !strings.Contains(out, line+"\n") {
			t.Errorf("missing %s", line)
		}
	}
}

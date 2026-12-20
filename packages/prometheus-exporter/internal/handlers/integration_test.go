//go:build integration

package handlers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"prometheus-exporter/internal/auth"
	"prometheus-exporter/internal/store"

	"github.com/jackc/pgx/v5/pgxpool"
)

func postgresURL(t *testing.T) string {
	t.Helper()
	get := func(key, fallback string) string {
		if v := os.Getenv(key); v != "" {
			return v
		}
		return fallback
	}
	u := url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(get("POSTGRES_USERNAME", "postgres"), get("POSTGRES_PASSWORD", "postgres")),
		Host:     get("POSTGRES_HOST", "localhost") + ":" + get("POSTGRES_PORT", "15432"),
		Path:     "/" + get("POSTGRES_DATABASE", "yucca"),
		RawQuery: "sslmode=disable",
	}
	return u.String()
}

func randomHex(t *testing.T) string {
	t.Helper()
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

type fixture struct {
	db     *pgxpool.Pool
	userID string
}

func (f *fixture) exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := f.db.Exec(context.Background(), sql, args...); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func (f *fixture) id(t *testing.T, sql string, args ...any) string {
	t.Helper()
	var id string
	if err := f.db.QueryRow(context.Background(), sql, args...).Scan(&id); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
	return id
}

func (f *fixture) token(t *testing.T, scopes []string, expiresAt *time.Time) string {
	t.Helper()
	secret := "fbt_" + randomHex(t)
	sum := sha256.Sum256([]byte(secret))
	f.exec(t, `INSERT INTO "apiTokens" ("userId", name, "tokenHash", prefix, scopes, "expiresAt") VALUES ($1, 'prometheus', $2, $3, $4, $5)`,
		f.userID, hex.EncodeToString(sum[:]), secret[:12], scopes, expiresAt)
	return secret
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, postgresURL(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	f := &fixture{db: pool}
	suffix := randomHex(t)
	f.userID = f.id(t, `INSERT INTO users (sub, name, email) VALUES ($1, 'Exporter Test', $2) RETURNING id::text`,
		"prometheus-exporter-"+suffix, "prometheus-exporter-"+suffix+"@example.com")
	t.Cleanup(func() {
		f.exec(t, `DELETE FROM repositories WHERE "userId" = $1`, f.userID)
		f.exec(t, `DELETE FROM users WHERE id = $1`, f.userID)
	})
	return f
}

func newIntegrationServer(t *testing.T) *Server {
	t.Helper()
	db, err := store.New(context.Background(), postgresURL(t), 2)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	statuses, err := db.BackupStatuses(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return &Server{Auth: auth.NewAuthenticator(db, time.Minute), Data: db, Statuses: statuses, ScrapeTimeout: 10 * time.Second}
}

func get(t *testing.T, s *Server, secret string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, ScrapePath, nil)
	r.Header.Set("Authorization", "Bearer "+secret)
	r.Header.Set("X-Forwarded-For", "203.0.113.7")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	return w
}

func TestIntegrationScrapesTheTokenOwnersData(t *testing.T) {
	f := newFixture(t)
	other := newFixture(t)
	s := newIntegrationServer(t)

	connectionID := f.id(t, `INSERT INTO connections ("userId", type, name, "clientName") VALUES ($1, 'immich', 'Immich', 'Immich') RETURNING id::text`, f.userID)
	repositoryID := f.id(t, `INSERT INTO repositories ("userId", "connectionId", name, worm) VALUES ($1, $2, 'Photos "family"', true) RETURNING id::text`, f.userID, connectionID)
	f.exec(t, `INSERT INTO "repositoryMetrics" (id, "sizeBytes", "lastBackup", "lastBackupStatus", "lastBackupDuration", "lastSuccessfulBackup") VALUES ($1, 4096, '2026-12-20T00:00:00Z', 'failed', 1500, '2026-12-19T00:00:00Z')`, repositoryID)
	f.exec(t, `INSERT INTO "repositoryMeter" ("repositoryId", "sizeBytes", "objectCount") VALUES ($1, 8192, 3)`, repositoryID)
	f.exec(t, `INSERT INTO "connectionMetrics" ("connectionId", "sizeBytes", "objectCount", "billableBytes", "repositoryCount") VALUES ($1, 8192, 3, 16384, 1)`, connectionID)

	otherConnection := other.id(t, `INSERT INTO connections ("userId", type, name, "clientName") VALUES ($1, 'restic', 'secret-host', 'secret-host') RETURNING id::text`, other.userID)
	otherRepository := other.id(t, `INSERT INTO repositories ("userId", "connectionId", name, worm) VALUES ($1, $2, 'Not yours', false) RETURNING id::text`, other.userID, otherConnection)

	secret := f.token(t, []string{"metrics:read"}, nil)
	w := get(t, s, secret)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	body := w.Body.String()

	labels := fmt.Sprintf(`repository_id="%s",repository="Photos \"family\"",connection_id="%s"`, repositoryID, connectionID)
	connection := fmt.Sprintf(`connection_id="%s",connection="Immich",connection_type="immich"`, connectionID)
	for _, line := range []string{
		`futo_backups_repository_info{` + labels + `,connection_type="immich",write_once="true"} 1`,
		`futo_backups_repository_size_bytes{` + labels + `} 4096`,
		`futo_backups_repository_stored_bytes{` + labels + `} 8192`,
		`futo_backups_repository_stored_objects{` + labels + `} 3`,
		`futo_backups_repository_last_backup_timestamp_seconds{` + labels + `} 1797724800`,
		`futo_backups_repository_last_successful_backup_timestamp_seconds{` + labels + `} 1797638400`,
		`futo_backups_repository_last_backup_duration_seconds{` + labels + `} 1.5`,
		`futo_backups_repository_last_backup_status{` + labels + `,status="failed"} 1`,
		`futo_backups_repository_last_backup_status{` + labels + `,status="complete"} 0`,
		`futo_backups_connection_repositories{` + connection + `} 1`,
		`futo_backups_connection_billable_bytes{` + connection + `} 16384`,
	} {
		if !strings.Contains(body, line+"\n") {
			t.Errorf("missing %s", line)
		}
	}
	for _, leaked := range []string{other.userID, otherConnection, otherRepository, "secret-host", "Not yours"} {
		if strings.Contains(body, leaked) {
			t.Errorf("leaked another user's %s", leaked)
		}
	}

	var lastUsedIP string
	if err := f.db.QueryRow(context.Background(), `SELECT "lastUsedIp" FROM "apiTokens" WHERE "userId" = $1`, f.userID).Scan(&lastUsedIP); err != nil {
		t.Fatal(err)
	}
	if lastUsedIP != "203.0.113.7" {
		t.Errorf("lastUsedIp = %q", lastUsedIP)
	}
}

func TestIntegrationRejectsTokensYuccaAPIWouldReject(t *testing.T) {
	f := newFixture(t)
	disabledUser := newFixture(t)
	s := newIntegrationServer(t)
	past := time.Now().Add(-time.Hour)

	disabled := disabledUser.token(t, []string{"metrics:read"}, nil)
	disabledUser.exec(t, `UPDATE users SET disabled = true WHERE id = $1`, disabledUser.userID)

	cases := []struct {
		name   string
		secret string
		want   int
	}{
		{"expired", f.token(t, []string{"metrics:read"}, &past), http.StatusUnauthorized},
		{"wrong scope", f.token(t, []string{"repositories:read"}, nil), http.StatusForbidden},
		{"unknown", "fbt_" + randomHex(t), http.StatusUnauthorized},
		{"disabled user", disabled, http.StatusUnauthorized},
	}

	for _, c := range cases {
		if w := get(t, s, c.secret); w.Code != c.want {
			t.Errorf("%s: status %d, want %d", c.name, w.Code, c.want)
		}
	}
}

func TestIntegrationReadsBackupStatusesFromTheSchema(t *testing.T) {
	s := newIntegrationServer(t)
	for _, status := range []string{"complete", "warn", "failed"} {
		if !slices.Contains(s.Statuses, status) {
			t.Errorf("statuses %v missing %s", s.Statuses, status)
		}
	}
}

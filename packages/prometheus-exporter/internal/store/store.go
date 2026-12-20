package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Token struct {
	ID         string
	UserID     string
	Scopes     []string
	ExpiresAt  *time.Time
	LastUsedAt *time.Time
	LastUsedIP *string
}

type Repository struct {
	ID                   string
	Name                 string
	ConnectionID         string
	ConnectionType       string
	WriteOnce            bool
	SizeBytes            *int64
	LastStarted          *time.Time
	LastBackup           *time.Time
	LastBackupStatus     *string
	LastBackupDurationMS *int64
	LastSuccessfulBackup *time.Time
	StoredBytes          *int64
	StoredObjects        *int64
	SchedulePaused       *bool
	OverdueSince         *time.Time
}

type Connection struct {
	ID              string
	Name            string
	Type            string
	RepositoryCount int64
	StoredBytes     *int64
	StoredObjects   *int64
	BillableBytes   *int64
	LastSeenAt      *time.Time
}

type Store struct {
	pool *pgxpool.Pool
}

func New(ctx context.Context, url string, maxConns int32) (*Store, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("parsing Postgres URL: %w", err)
	}
	cfg.MaxConns = maxConns
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("connecting to Postgres: %w", err)
	}
	return &Store{pool: pool}, nil
}

func (s *Store) Close() { s.pool.Close() }

func (s *Store) Ping(ctx context.Context) error { return s.pool.Ping(ctx) }

const tokenByHashSQL = `
SELECT t.id::text, t."userId"::text, t.scopes, t."expiresAt", t."lastUsedAt", t."lastUsedIp"
FROM "apiTokens" t
JOIN users u ON u.id = t."userId"
WHERE t."tokenHash" = $1 AND u.disabled = false`

func (s *Store) TokenByHash(ctx context.Context, hash string) (*Token, error) {
	var t Token
	err := s.pool.QueryRow(ctx, tokenByHashSQL, hash).
		Scan(&t.ID, &t.UserID, &t.Scopes, &t.ExpiresAt, &t.LastUsedAt, &t.LastUsedIP)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("looking up API token: %w", err)
	}
	return &t, nil
}

func (s *Store) TouchToken(ctx context.Context, id string, ip *string, at time.Time) error {
	_, err := s.pool.Exec(ctx, `UPDATE "apiTokens" SET "lastUsedAt" = $2, "lastUsedIp" = $3 WHERE id = $1`, id, at, ip)
	if err != nil {
		return fmt.Errorf("recording API token use: %w", err)
	}
	return nil
}

const repositoriesSQL = `
SELECT
  r.id::text, r.name, r."connectionId"::text, c.type, r.worm,
  m."sizeBytes", m."lastStarted", m."lastBackup", m."lastBackupStatus"::text,
  m."lastBackupDuration"::bigint, m."lastSuccessfulBackup",
  mt."sizeBytes", mt."objectCount",
  s.paused, s."overdueSince"
FROM repositories r
JOIN connections c ON c.id = r."connectionId"
LEFT JOIN "repositoryMetrics" m ON m.id = r.id
LEFT JOIN "repositoryMeter" mt ON mt."repositoryId" = r.id
LEFT JOIN "repositorySchedules" s ON s."repositoryId" = r.id
WHERE r."userId" = $1::uuid
ORDER BY r.name, r.id`

func (s *Store) Repositories(ctx context.Context, userID string) ([]Repository, error) {
	rows, err := s.pool.Query(ctx, repositoriesSQL, userID)
	if err != nil {
		return nil, fmt.Errorf("listing repositories: %w", err)
	}
	repositories, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Repository, error) {
		var r Repository
		err := row.Scan(
			&r.ID, &r.Name, &r.ConnectionID, &r.ConnectionType, &r.WriteOnce,
			&r.SizeBytes, &r.LastStarted, &r.LastBackup, &r.LastBackupStatus,
			&r.LastBackupDurationMS, &r.LastSuccessfulBackup,
			&r.StoredBytes, &r.StoredObjects,
			&r.SchedulePaused, &r.OverdueSince,
		)
		return r, err
	})
	if err != nil {
		return nil, fmt.Errorf("reading repositories: %w", err)
	}
	return repositories, nil
}

const connectionsSQL = `
SELECT
  c.id::text, c.name, c.type,
  (SELECT count(*) FROM repositories r WHERE r."connectionId" = c.id),
  cm."sizeBytes", cm."objectCount", cm."billableBytes",
  c."lastSeenAt"
FROM connections c
LEFT JOIN "connectionMetrics" cm ON cm."connectionId" = c.id
WHERE c."userId" = $1::uuid
ORDER BY c."createdAt", c.id`

func (s *Store) Connections(ctx context.Context, userID string) ([]Connection, error) {
	rows, err := s.pool.Query(ctx, connectionsSQL, userID)
	if err != nil {
		return nil, fmt.Errorf("listing connections: %w", err)
	}
	connections, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Connection, error) {
		var c Connection
		err := row.Scan(
			&c.ID, &c.Name, &c.Type, &c.RepositoryCount,
			&c.StoredBytes, &c.StoredObjects, &c.BillableBytes, &c.LastSeenAt,
		)
		return c, err
	})
	if err != nil {
		return nil, fmt.Errorf("reading connections: %w", err)
	}
	return connections, nil
}

func (s *Store) BackupStatuses(ctx context.Context) ([]string, error) {
	var statuses []string
	err := s.pool.QueryRow(ctx, `SELECT enum_range(NULL::backup_status_enum)::text[]`).Scan(&statuses)
	if err != nil {
		return nil, fmt.Errorf("reading backup statuses: %w", err)
	}
	return statuses, nil
}

package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"prometheus-exporter/internal/auth"
	"prometheus-exporter/internal/config"
	"prometheus-exporter/internal/handlers"
	"prometheus-exporter/internal/store"
	"prometheus-exporter/internal/version"

	"github.com/rs/zerolog"
	"github.com/rs/zerolog/log"
)

func main() {
	zerolog.TimeFieldFormat = time.RFC3339
	zerolog.TimestampFunc = func() time.Time { return time.Now().UTC() }

	cfg := config.LoadConfig()

	var output io.Writer = os.Stderr
	if cfg.LogPretty {
		output = zerolog.ConsoleWriter{Out: os.Stderr, TimeFormat: time.RFC3339}
	}
	log.Logger = zerolog.New(output).With().Timestamp().Caller().Logger()
	zerolog.SetGlobalLevel(cfg.LogLevel)

	addr := fmt.Sprintf(":%d", cfg.Port)
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatal().Err(err).Str("addr", addr).Msg("failed to bind listener")
	}

	startupCtx, cancelStartup := context.WithTimeout(context.Background(), cfg.StartupTimeout)
	db, err := store.New(startupCtx, cfg.PostgresURL, cfg.MaxDBConns)
	if err != nil {
		log.Fatal().Err(err).Msg("failed to set up Postgres")
	}
	defer db.Close()
	statuses, err := retryUntilDone(startupCtx, 2*time.Second, db.BackupStatuses, func(err error) {
		log.Warn().Err(err).Msg("waiting for yucca-api to migrate the schema")
	})
	cancelStartup()
	if err != nil {
		log.Fatal().Err(err).Msg("failed to read backup statuses from Postgres")
	}

	srv := &handlers.Server{
		Auth:          auth.NewAuthenticator(db, cfg.TokenCacheTTL),
		Data:          db,
		Statuses:      statuses,
		ScrapeTimeout: cfg.ScrapeTimeout,
	}

	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      cfg.ScrapeTimeout + 20*time.Second,
		IdleTimeout:       2 * time.Minute,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Info().Int("port", cfg.Port).Str("version", version.Version).Msg("starting prometheus-exporter")
		if err := httpSrv.Serve(listener); err != nil && err != http.ErrServerClosed {
			log.Fatal().Err(err).Msg("server error")
		}
	}()

	<-ctx.Done()
	stop()

	if err := drain(srv, httpSrv, cfg.DrainDelay, cfg.ShutdownTimeout); err != nil {
		log.Error().Err(err).Msg("shutdown deadline hit with requests still in flight")
	}
	log.Info().Msg("shutdown complete")
}

func drain(srv *handlers.Server, httpSrv *http.Server, delay, timeout time.Duration) error {
	srv.BeginDrain()
	log.Info().Dur("drain_delay", delay).Msg("draining: readiness failing, still serving")
	time.Sleep(delay)

	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	log.Info().Dur("timeout", timeout).Msg("closing listener, waiting for in-flight requests")
	return httpSrv.Shutdown(ctx)
}

func retryUntilDone[T any](ctx context.Context, interval time.Duration, attempt func(context.Context) (T, error), onRetry func(error)) (T, error) {
	for {
		result, err := attempt(ctx)
		if err == nil {
			return result, nil
		}
		select {
		case <-ctx.Done():
			return result, fmt.Errorf("%w (last error: %w)", ctx.Err(), err)
		case <-time.After(interval):
			onRetry(err)
		}
	}
}

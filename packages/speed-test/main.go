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

	"speed-test/internal/config"
	"speed-test/internal/handlers"
	"speed-test/internal/otel"
	"speed-test/internal/session"
	"speed-test/internal/version"
	"speed-test/internal/yuccaapi"

	"github.com/rs/zerolog"
	"github.com/rs/zerolog/log"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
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

	var meterProvider *sdkmetric.MeterProvider
	var m *handlers.Metrics
	if cfg.OTLPMetricsEnabled {
		meterProvider, err = otel.SetupMeterProvider(context.Background(), cfg)
		if err != nil {
			log.Fatal().Err(err).Msg("failed to setup meter provider")
		}
		m, err = handlers.NewMetrics(meterProvider.Meter("speed-test"))
		if err != nil {
			log.Fatal().Err(err).Msg("failed to create metrics")
		}
		log.Info().Str("endpoint", cfg.OTLPMetricsEndpoint).Msg("OpenTelemetry metrics enabled")
	}

	tests := session.NewRegistry(yuccaapi.NewClient(cfg.YuccaAPIURL, cfg.InternalSecret), cfg.MaxBitsPerSecond, m.RecordOutcome)
	if meterProvider != nil {
		if err := handlers.ObserveTraffic(meterProvider.Meter("speed-test"), tests); err != nil {
			log.Fatal().Err(err).Msg("failed to create traffic metrics")
		}
	}

	srv := &handlers.Server{
		JWTKeys:                cfg.JWTKeys,
		Tests:                  tests,
		UploadReplyDelay:       cfg.UploadReplyDelay,
		DownloadFirstByteDelay: cfg.DownloadFirstByteDelay,
	}
	httpSrv := srv.HTTPServer(addr)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	meterCtx, stopMeter := context.WithCancel(context.Background())
	defer stopMeter()
	go tests.MeterTraffic(meterCtx)

	go func() {
		log.Info().Int("port", cfg.Port).Str("version", version.Version).Msg("starting speed-test")
		if err := httpSrv.Serve(listener); err != nil && err != http.ErrServerClosed {
			log.Fatal().Err(err).Msg("server error")
		}
	}()

	<-ctx.Done()
	stop()

	if err := drain(srv, httpSrv, cfg.DrainDelay, cfg.ShutdownTimeout); err != nil {
		log.Error().Err(err).Msg("shutdown deadline hit with requests still in flight")
	}

	if meterProvider != nil {
		telemetryCtx, cancelTelemetry := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancelTelemetry()
		if err := meterProvider.Shutdown(telemetryCtx); err != nil {
			log.Error().Err(err).Msg("meter provider shutdown error")
		}
	}

	log.Info().Msg("shutdown complete")
}

func drain(srv *handlers.Server, httpSrv *http.Server, delay, timeout time.Duration) error {
	srv.BeginDrain()
	log.Info().Dur("drain_delay", delay).Msg("draining: refusing new tests, still serving running ones")
	time.Sleep(delay)

	testsCtx, cancelTests := context.WithTimeout(context.Background(), timeout)
	defer cancelTests()
	log.Info().Dur("timeout", timeout).Msg("waiting for running tests")
	srv.Tests.Drain(testsCtx)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return httpSrv.Shutdown(ctx)
}

package config

import (
	"net/url"
	"os"
	"strconv"
	"time"

	"github.com/rs/zerolog"
	"github.com/rs/zerolog/log"
)

type Config struct {
	Port        int
	PostgresURL string
	MaxDBConns  int32

	TokenCacheTTL   time.Duration
	ScrapeTimeout   time.Duration
	StartupTimeout  time.Duration
	DrainDelay      time.Duration
	ShutdownTimeout time.Duration

	LogLevel  zerolog.Level
	LogPretty bool
}

func LoadConfig() Config {
	port := envIntMin("PROMETHEUS_EXPORTER_PORT", 0, 1000)
	if port == 0 {
		log.Fatal().Msg("PROMETHEUS_EXPORTER_PORT is required")
	}

	postgresURL, err := buildPostgresURL(
		requireEnv("POSTGRES_HOST"),
		envIntMin("POSTGRES_PORT", 5432, 1),
		requireEnv("POSTGRES_USERNAME"),
		requireEnv("POSTGRES_PASSWORD"),
		requireEnv("POSTGRES_DATABASE"),
		os.Getenv("POSTGRES_SSL"),
	)
	if err != nil {
		log.Fatal().Err(err).Msg("invalid Postgres settings")
	}

	logLevel := zerolog.InfoLevel
	if v := os.Getenv("LOG_LEVEL"); v != "" {
		parsed, err := zerolog.ParseLevel(v)
		if err != nil {
			log.Fatal().Str("value", v).Msg("LOG_LEVEL must be a valid level (trace, debug, info, warn, error, fatal, panic)")
		}
		logLevel = parsed
	}

	logPretty := false
	if v := os.Getenv("LOG_FORMAT"); v != "" {
		switch v {
		case "json":
		case "pretty":
			logPretty = true
		default:
			log.Fatal().Str("value", v).Msg("LOG_FORMAT must be 'json' or 'pretty'")
		}
	}

	return Config{
		Port:            port,
		PostgresURL:     postgresURL,
		MaxDBConns:      int32(envIntMin("POSTGRES_MAX_CONNECTIONS", 4, 1)),
		TokenCacheTTL:   envDurationMS("API_TOKEN_CACHE_TTL_MS", 30*time.Second),
		ScrapeTimeout:   envDurationMS("SCRAPE_TIMEOUT_MS", 10*time.Second),
		StartupTimeout:  envDurationMS("STARTUP_TIMEOUT_MS", 2*time.Minute),
		DrainDelay:      envDurationMS("DRAIN_DELAY_MS", 15*time.Second),
		ShutdownTimeout: envDurationMS("SHUTDOWN_TIMEOUT_MS", 30*time.Second),
		LogLevel:        logLevel,
		LogPretty:       logPretty,
	}
}

var sslModes = map[string]string{
	"":            "disable",
	"false":       "disable",
	"true":        "require",
	"allow":       "allow",
	"prefer":      "prefer",
	"require":     "require",
	"verify-full": "verify-full",
}

func buildPostgresURL(host string, port int, username, password, database, ssl string) (string, error) {
	mode, ok := sslModes[ssl]
	if !ok {
		return "", &invalidSSLError{value: ssl}
	}
	u := url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(username, password),
		Host:     host + ":" + strconv.Itoa(port),
		Path:     "/" + database,
		RawQuery: url.Values{"sslmode": {mode}}.Encode(),
	}
	return u.String(), nil
}

type invalidSSLError struct{ value string }

func (e *invalidSSLError) Error() string {
	return "POSTGRES_SSL must be true, false, allow, prefer, require or verify-full, got " + strconv.Quote(e.value)
}

func requireEnv(key string) string {
	v := os.Getenv(key)
	if v == "" {
		log.Fatal().Msgf("%s is required", key)
	}
	return v
}

func envIntMin(key string, fallback, minimum int) int {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < minimum {
		log.Fatal().Msgf("%s must be a number >= %d", key, minimum)
	}
	return n
}

func envDurationMS(key string, fallback time.Duration) time.Duration {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}
	ms, err := strconv.Atoi(v)
	if err != nil || ms < 0 {
		log.Fatal().Msgf("%s must be a number >= 0", key)
	}
	return time.Duration(ms) * time.Millisecond
}

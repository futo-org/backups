package config

import (
	"testing"
	"time"

	"hybridjwt"
)

func setRequired(t *testing.T) {
	t.Helper()
	key, err := hybridjwt.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range map[string]string{
		"SPEED_TEST_PORT":       "3050",
		"YUCCA_API_URL":         "http://yucca-api:3020/api",
		"INTERNAL_SECRET":       "secret",
		"JWT_PUBLIC_KEY":        "",
		"JWT_HYBRID_PUBLIC_KEY": key.Public().JWK(),
		"OTLP_METRICS_ENDPOINT": "",
	} {
		t.Setenv(name, value)
	}
}

func TestDefaults(t *testing.T) {
	setRequired(t)
	cfg := LoadConfig()
	if cfg.UploadReplyDelay != 60*time.Millisecond || cfg.DownloadFirstByteDelay != 40*time.Millisecond {
		t.Errorf("delays: %s, %s", cfg.UploadReplyDelay, cfg.DownloadFirstByteDelay)
	}
	if cfg.MaxBitsPerSecond != 10_000_000_000 {
		t.Errorf("limit: %d", cfg.MaxBitsPerSecond)
	}
	if cfg.OTLPMetricsEnabled {
		t.Error("metrics enabled without an endpoint")
	}
}

func TestOverrides(t *testing.T) {
	setRequired(t)
	t.Setenv("UPLOAD_REPLY_DELAY_MS", "0")
	t.Setenv("DOWNLOAD_FIRST_BYTE_DELAY_MS", "15")
	t.Setenv("MAX_BITS_PER_SECOND", "1000000000")
	cfg := LoadConfig()
	if cfg.UploadReplyDelay != 0 || cfg.DownloadFirstByteDelay != 15*time.Millisecond || cfg.MaxBitsPerSecond != 1_000_000_000 {
		t.Errorf("got %+v", cfg)
	}
}

func TestDefaultMetricsIntervalStaysUnderTheCollectorIdleTimeout(t *testing.T) {
	if defaultOTLPMetricsInterval >= time.Minute {
		t.Fatalf("default metrics interval %s reaches vmagent's 1m idle timeout", defaultOTLPMetricsInterval)
	}
}

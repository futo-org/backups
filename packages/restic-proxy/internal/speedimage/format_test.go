package speedimage

import (
	"testing"

	"restic-proxy/internal/client"
)

func TestFormat(t *testing.T) {
	cases := []struct {
		bitsPerSecond int64
		capped        bool
		limit         int64
		want          string
	}{
		{bitsPerSecond: 40_000, want: "0.0 Mbps"},
		{bitsPerSecond: 420_000, want: "0.4 Mbps"},
		{bitsPerSecond: 4_000_000, want: "4.0 Mbps"},
		{bitsPerSecond: 9_940_000, want: "9.9 Mbps"},
		{bitsPerSecond: 9_960_000, want: "10 Mbps"},
		{bitsPerSecond: 18_400_000, want: "18 Mbps"},
		{bitsPerSecond: 938_000_000, want: "938 Mbps"},
		{bitsPerSecond: 999_400_000, want: "999 Mbps"},
		{bitsPerSecond: 999_600_000, want: "1.0 Gbps"},
		{bitsPerSecond: 1_000_000_000, want: "1.0 Gbps"},
		{bitsPerSecond: 8_700_000_000, want: "8.7 Gbps"},
		{bitsPerSecond: 12_000_000_000, want: "12 Gbps"},
		{bitsPerSecond: 9_612_000_000, capped: true, limit: 10_000_000_000, want: "10+ Gbps"},
		{bitsPerSecond: 961_000_000, capped: true, limit: 1_000_000_000, want: "1+ Gbps"},
		{bitsPerSecond: 2_400_000_000, capped: true, limit: 2_500_000_000, want: "2.5+ Gbps"},
		{bitsPerSecond: 96_000_000, capped: true, limit: 100_000_000, want: "100+ Mbps"},
	}

	for _, tc := range cases {
		t.Run(tc.want, func(t *testing.T) {
			stage := client.SpeedTestStageResult{BitsPerSecond: tc.bitsPerSecond, Capped: tc.capped}
			unit := unitOf(shownBitsPerSecond(stage, tc.limit))
			if got := unit.formatStage(stage, tc.limit) + " " + unit.name; got != tc.want {
				t.Errorf("expected %q, got %q", tc.want, got)
			}
		})
	}
}

func TestFormatLatency(t *testing.T) {
	ms := func(count float64) *float64 { return &count }
	cases := []struct {
		name             string
		upload, download client.SpeedTestMeasurement
		expected         string
	}{
		{name: "both measured", upload: client.SpeedTestMeasurement{RttMs: ms(23.4), JitterMs: ms(1.44)}, download: client.SpeedTestMeasurement{RttMs: ms(50), JitterMs: ms(9)}, expected: "Latency 23 ms, jitter 1.4 ms"},
		{name: "only the download", download: client.SpeedTestMeasurement{RttMs: ms(9.96), JitterMs: ms(0)}, expected: "Latency 10 ms, jitter 0.0 ms"},
		{name: "no jitter", upload: client.SpeedTestMeasurement{RttMs: ms(612)}, expected: "Latency 612 ms"},
		{name: "not measured"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if actual := formatLatency(tc.upload, tc.download); actual != tc.expected {
				t.Errorf("expected %q, got %q", tc.expected, actual)
			}
		})
	}
}

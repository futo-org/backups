package speedimage

import (
	"math"
	"strconv"
	"strings"

	"restic-proxy/internal/client"
)

type unit struct {
	name          string
	bitsPerSecond float64
}

var (
	mbps = unit{name: "Mbps", bitsPerSecond: 1e6}
	gbps = unit{name: "Gbps", bitsPerSecond: 1e9}
)

func unitOf(bitsPerSecond int64) unit {
	if math.Round(float64(bitsPerSecond)/mbps.bitsPerSecond) >= 1000 {
		return gbps
	}

	return mbps
}

func (u unit) format(bitsPerSecond int64) string {
	return formatNumber(float64(bitsPerSecond) / u.bitsPerSecond)
}

func formatNumber(value float64) string {
	if math.Round(value*10) < 100 {
		return strconv.FormatFloat(value, 'f', 1, 64)
	}

	return strconv.FormatFloat(value, 'f', 0, 64)
}

func formatLatency(upload, download client.SpeedTestMeasurement) string {
	measured := upload
	if measured.RttMs == nil {
		measured = download
	}

	switch {
	case measured.RttMs == nil:
		return ""
	case measured.JitterMs == nil:
		return formatRtt(*measured.RttMs)
	default:
		return formatRtt(*measured.RttMs) + ", jitter " + formatNumber(*measured.JitterMs) + " ms"
	}
}

func formatRtt(ms float64) string {
	return "Latency " + formatNumber(ms) + " ms"
}

func (u unit) formatStage(stage client.SpeedTestStageResult, maxBitsPerSecond int64) string {
	if stage.Capped {
		return strings.TrimSuffix(u.format(maxBitsPerSecond), ".0") + "+"
	}

	return u.format(stage.BitsPerSecond)
}

func shownBitsPerSecond(stage client.SpeedTestStageResult, maxBitsPerSecond int64) int64 {
	if stage.Capped {
		return maxBitsPerSecond
	}

	return stage.BitsPerSecond
}

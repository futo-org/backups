package measure

import (
	"math"
	"time"
)

type Direction string

const (
	Upload   Direction = "upload"
	Download Direction = "download"
)

var Directions = []Direction{Upload, Download}

const (
	BucketWidth = 100 * time.Millisecond

	minCoverage = 0.75
	cappedShare = 0.95
)

type Stage struct {
	Connections int   `json:"connections"`
	DurationMs  int64 `json:"durationMs"`
	WarmupMs    int64 `json:"warmupMs"`
}

func (s Stage) Duration() time.Duration { return time.Duration(s.DurationMs) * time.Millisecond }

func (s Stage) Warmup() time.Duration { return time.Duration(s.WarmupMs) * time.Millisecond }

func TotalDuration(stages []Stage) time.Duration {
	var total time.Duration
	for _, stage := range stages {
		total += stage.Duration()
	}
	return total
}

func MaxConnections(stages []Stage) int {
	most := 0
	for _, stage := range stages {
		most = max(most, stage.Connections)
	}
	return most
}

type StageResult struct {
	Connections       int     `json:"connections"`
	OpenedConnections int     `json:"openedConnections"`
	BitsPerSecond     int64   `json:"bitsPerSecond"`
	Capped            bool    `json:"capped"`
	Samples           []int64 `json:"samples"`
}

type Run struct {
	Stages           []Stage
	MaxBitsPerSecond int64
	Opened           []int
	Buckets          []int64
	Covered          time.Duration
}

// Results leaves out the stage the run stopped in unless most of it was covered, and every stage after it.
func (r Run) Results() []StageResult {
	results := []StageResult{}
	var start time.Duration
	for i, stage := range r.Stages {
		end := start + stage.Duration()
		if r.Covered < end {
			if float64(r.Covered-start) < minCoverage*float64(stage.Duration()) {
				break
			}
			end = r.Covered.Truncate(BucketWidth)
		}
		measuredFrom := start + stage.Warmup()
		if end <= measuredFrom {
			break
		}

		speed := r.bitsPerSecond(measuredFrom, end)
		results = append(results, StageResult{
			Connections:       stage.Connections,
			OpenedConnections: r.Opened[i],
			BitsPerSecond:     speed,
			Capped:            float64(speed) >= cappedShare*float64(r.MaxBitsPerSecond),
			Samples:           r.samples(measuredFrom, end),
		})
		start += stage.Duration()
	}
	return results
}

func (r Run) samples(from, to time.Duration) []int64 {
	samples := []int64{}
	for ; from+time.Second <= to; from += time.Second {
		samples = append(samples, r.bitsPerSecond(from, from+time.Second))
	}
	return samples
}

func (r Run) bitsPerSecond(from, to time.Duration) int64 {
	return int64(math.Round(r.bytesBetween(from, to) * 8 / (to - from).Seconds()))
}

func (r Run) bytesBetween(from, to time.Duration) float64 {
	var total float64
	for i := int(from / BucketWidth); i < len(r.Buckets); i++ {
		bucketStart := time.Duration(i) * BucketWidth
		if bucketStart >= to {
			break
		}
		overlap := min(to, bucketStart+BucketWidth) - max(from, bucketStart)
		total += float64(r.Buckets[i]) * float64(overlap) / float64(BucketWidth)
	}
	return total
}

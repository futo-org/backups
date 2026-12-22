package session

import (
	"slices"
	"sync/atomic"
	"time"
)

// Longer than the metrics export interval, so every second of a short test shows up in at least one export.
const peakSeconds = 60

type Traffic struct {
	total             atomic.Int64
	bitsPerSecond     atomic.Int64
	peakBitsPerSecond atomic.Int64

	recent [peakSeconds]int64
	next   int
}

func (t *Traffic) Total() int64 { return t.total.Load() }

func (t *Traffic) BitsPerSecond() int64 { return t.bitsPerSecond.Load() }

func (t *Traffic) PeakBitsPerSecond() int64 { return t.peakBitsPerSecond.Load() }

func (t *Traffic) sample(previous int64, over time.Duration) int64 {
	total := t.total.Load()
	speed := int64(float64(total-previous) * 8 / over.Seconds())
	t.recent[t.next] = speed
	t.next = (t.next + 1) % peakSeconds
	t.bitsPerSecond.Store(speed)
	t.peakBitsPerSecond.Store(slices.Max(t.recent[:]))
	return total
}

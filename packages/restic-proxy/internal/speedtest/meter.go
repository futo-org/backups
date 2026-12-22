package speedtest

import (
	"sync"
	"sync/atomic"
	"time"
)

const bucketWidth = 100 * time.Millisecond

type meter struct {
	once    sync.Once
	started chan struct{}
	start   time.Time
	buckets []atomic.Int64
	bytes   atomic.Int64
}

func newMeter(capacity time.Duration) *meter {
	return &meter{started: make(chan struct{}), buckets: make([]atomic.Int64, bucketsIn(capacity))}
}

func bucketsIn(duration time.Duration) int {
	return int((duration + bucketWidth - 1) / bucketWidth)
}

func (m *meter) add(count int) {
	m.once.Do(func() {
		m.start = time.Now()
		close(m.started)
	})

	m.bytes.Add(int64(count))
	if bucket := int(time.Since(m.start) / bucketWidth); bucket < len(m.buckets) {
		m.buckets[bucket].Add(int64(count))
	}
}

func (m *meter) total() int64 {
	return m.bytes.Load()
}

func (m *meter) bucketsUntil(end time.Duration) []int64 {
	counts := make([]int64, min(bucketsIn(end), len(m.buckets)))
	for bucket := range counts {
		counts[bucket] = m.buckets[bucket].Load()
	}

	return counts
}

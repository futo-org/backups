package speedtest

import (
	"slices"
	"sync"
	"time"
)

type latency struct {
	rtt    *time.Duration
	jitter *time.Duration
}

func latencyOf(rtts []time.Duration) latency {
	if len(rtts) == 0 {
		return latency{}
	}

	lowest := slices.Min(rtts)
	if len(rtts) == 1 {
		return latency{rtt: &lowest}
	}

	changes := time.Duration(0)
	for i, rtt := range rtts[1:] {
		changes += (rtt - rtts[i]).Abs()
	}
	jitter := changes / time.Duration(len(rtts)-1)

	return latency{rtt: &lowest, jitter: &jitter}
}

type loadedLatency struct {
	mu    sync.Mutex
	since time.Time
	rtts  []time.Duration
}

func (l *loadedLatency) begin() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.since = time.Now()
}

func (l *loadedLatency) add(sent time.Time, rtt time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.since.IsZero() && !sent.Before(l.since) {
		l.rtts = append(l.rtts, rtt)
	}
}

func (l *loadedLatency) median() *time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	count := len(l.rtts)
	if count == 0 {
		return nil
	}

	sorted := slices.Sorted(slices.Values(l.rtts))
	median := (sorted[(count-1)/2] + sorted[count/2]) / 2
	return &median
}

func inMilliseconds(duration *time.Duration) *float64 {
	if duration == nil {
		return nil
	}

	value := float64(duration.Round(100*time.Microsecond)) / float64(time.Millisecond)
	return &value
}

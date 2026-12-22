package speedtest

import (
	"testing"
	"time"
)

func TestLatencyOf(t *testing.T) {
	t.Parallel()
	ms := func(count float64) *float64 { return &count }
	cases := []struct {
		name        string
		rtts        []time.Duration
		rtt, jitter *float64
	}{
		{name: "no answers"},
		{name: "one answer", rtts: []time.Duration{23 * time.Millisecond}, rtt: ms(23)},
		{name: "a steady line", rtts: []time.Duration{20 * time.Millisecond, 20 * time.Millisecond, 20 * time.Millisecond}, rtt: ms(20), jitter: ms(0)},
		{name: "changes in both directions", rtts: []time.Duration{22 * time.Millisecond, 20 * time.Millisecond, 25 * time.Millisecond}, rtt: ms(20), jitter: ms(3.5)},
		{name: "less than a millisecond", rtts: []time.Duration{340 * time.Microsecond, 460 * time.Microsecond}, rtt: ms(0.3), jitter: ms(0.1)},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			measured := latencyOf(tc.rtts)
			expectMilliseconds(t, "round trip time", inMilliseconds(measured.rtt), tc.rtt)
			expectMilliseconds(t, "jitter", inMilliseconds(measured.jitter), tc.jitter)
		})
	}
}

func TestLoadedLatency(t *testing.T) {
	t.Parallel()
	ms := func(count float64) *float64 { return &count }
	cases := []struct {
		name     string
		rtts     []time.Duration
		expected *float64
	}{
		{name: "no answers"},
		{name: "one answer", rtts: []time.Duration{3 * time.Second}, expected: ms(3000)},
		{name: "one slow answer", rtts: []time.Duration{90 * time.Millisecond, 2 * time.Second, 80 * time.Millisecond}, expected: ms(90)},
		{name: "an even number of answers", rtts: []time.Duration{40 * time.Millisecond, 10 * time.Millisecond, 30 * time.Millisecond, 20 * time.Millisecond}, expected: ms(25)},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var loaded loadedLatency
			loaded.add(time.Now(), time.Millisecond)
			loaded.begin()
			loaded.add(time.Now().Add(-time.Second), time.Millisecond)
			for _, rtt := range tc.rtts {
				loaded.add(time.Now(), rtt)
			}
			expectMilliseconds(t, "latency under load", inMilliseconds(loaded.median()), tc.expected)
		})
	}
}

func expectMilliseconds(t *testing.T, name string, actual, expected *float64) {
	t.Helper()
	if (actual == nil) != (expected == nil) || (actual != nil && *actual != *expected) {
		t.Errorf("expected a %s of %v, got %v", name, valueOrZero(expected), valueOrZero(actual))
	}
}

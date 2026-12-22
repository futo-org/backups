package speedtest

import (
	"context"
	"net/http"
	"slices"
	"testing"
	"testing/synctest"
	"time"
)

type roundTripper func(*http.Request) (*http.Response, error)

func (trip roundTripper) RoundTrip(request *http.Request) (*http.Response, error) {
	return trip(request)
}

func TestWatchPingsOnAScheduleHoweverSlowTheAnswers(t *testing.T) {
	ms := time.Millisecond
	cases := []struct {
		name     string
		rtt      time.Duration
		expected []time.Duration
	}{
		{name: "quick answers", rtt: 40 * ms, expected: []time.Duration{250 * ms, 500 * ms, 750 * ms, 1000 * ms}},
		{name: "answers slower than the interval", rtt: 600 * ms, expected: []time.Duration{250 * ms, 850 * ms, 1450 * ms, 2050 * ms}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithCancel(t.Context())
				began := time.Now()
				var sent []time.Duration
				answer := func(*http.Request) (*http.Response, error) {
					sent = append(sent, time.Since(began))
					time.Sleep(tc.rtt)
					return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody}, nil
				}
				s := &service{url: "http://speed-test", control: &http.Client{Transport: roundTripper(answer)}}

				s.watch(ctx, watcher{
					interval: loadedPingInterval,
					progress: func() int64 { return 0 },
					isFinal:  func(error) bool { return false },
					stop:     func(err error) { t.Errorf("stopped by %v", err) },
					timed: func(_ time.Time, rtt time.Duration) {
						if rtt != tc.rtt {
							t.Errorf("timed %s", rtt)
						}
						if len(sent) == len(tc.expected) {
							cancel()
						}
					},
				})

				if !slices.Equal(sent, tc.expected) {
					t.Errorf("pinged at %v", sent)
				}
			})
		})
	}
}

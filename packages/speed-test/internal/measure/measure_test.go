package measure

import (
	"reflect"
	"testing"
	"time"
)

const (
	megabit = 1_000_000
	gigabit = 1000 * megabit
)

var twoStages = []Stage{
	{Connections: 4, DurationMs: 6000, WarmupMs: 2000},
	{Connections: 8, DurationMs: 5000, WarmupMs: 1000},
}

func perBucket(bitsPerSecond int64) int64 { return bitsPerSecond / 8 / 10 }

func steady(bitsPerSecond int64, d time.Duration) []int64 {
	buckets := make([]int64, d/BucketWidth)
	for i := range buckets {
		buckets[i] = perBucket(bitsPerSecond)
	}
	return buckets
}

func joined(parts ...[]int64) []int64 {
	all := []int64{}
	for _, part := range parts {
		all = append(all, part...)
	}
	return all
}

func repeated(speed int64, times int) []int64 {
	speeds := []int64{}
	for range times {
		speeds = append(speeds, speed)
	}
	return speeds
}

func TestResults(t *testing.T) {
	cases := map[string]struct {
		stages  []Stage
		buckets []int64
		covered time.Duration
		want    []StageResult
	}{
		"both stages, warm-up ignored": {
			stages: twoStages,
			buckets: joined(
				steady(10*megabit, 2*time.Second), steady(400*megabit, 4*time.Second),
				steady(20*megabit, time.Second), steady(720*megabit, 4*time.Second),
			),
			covered: 11 * time.Second,
			want: []StageResult{
				{Connections: 4, OpenedConnections: 4, BitsPerSecond: 400 * megabit, Samples: repeated(400*megabit, 4)},
				{Connections: 8, OpenedConnections: 7, BitsPerSecond: 720 * megabit, Samples: repeated(720*megabit, 4)},
			},
		},
		"one sample per measured second": {
			stages: twoStages[:1],
			buckets: joined(
				steady(0, 2*time.Second), steady(100*megabit, time.Second), steady(200*megabit, time.Second),
				steady(300*megabit, time.Second), steady(400*megabit, time.Second),
			),
			covered: 6 * time.Second,
			want: []StageResult{{
				Connections: 4, OpenedConnections: 4, BitsPerSecond: 250 * megabit,
				Samples: []int64{100 * megabit, 200 * megabit, 300 * megabit, 400 * megabit},
			}},
		},
		"bytes after the last stage are ignored": {
			stages:  twoStages[:1],
			buckets: joined(steady(80*megabit, 6*time.Second), steady(5*gigabit, time.Second)),
			covered: 7 * time.Second,
			want:    []StageResult{{Connections: 4, OpenedConnections: 4, BitsPerSecond: 80 * megabit, Samples: repeated(80*megabit, 4)}},
		},
		"a line too slow to finish a piece": {
			stages:  twoStages,
			buckets: steady(1*megabit, 11*time.Second),
			covered: 11 * time.Second,
			want: []StageResult{
				{Connections: 4, OpenedConnections: 4, BitsPerSecond: 1 * megabit, Samples: repeated(1*megabit, 4)},
				{Connections: 8, OpenedConnections: 7, BitsPerSecond: 1 * megabit, Samples: repeated(1*megabit, 4)},
			},
		},
		"a stalled stage counts as zero": {
			stages:  twoStages[:1],
			buckets: []int64{1000},
			covered: 6 * time.Second,
			want:    []StageResult{{Connections: 4, OpenedConnections: 4, Samples: repeated(0, 4)}},
		},
		"last stage cut short is divided by the time it covered": {
			stages:  twoStages,
			buckets: joined(steady(100*megabit, 6*time.Second), steady(200*megabit, 4*time.Second)),
			covered: 10 * time.Second,
			want: []StageResult{
				{Connections: 4, OpenedConnections: 4, BitsPerSecond: 100 * megabit, Samples: repeated(100*megabit, 4)},
				{Connections: 8, OpenedConnections: 7, BitsPerSecond: 200 * megabit, Samples: repeated(200*megabit, 3)},
			},
		},
		"last stage at exactly 75%": {
			stages:  twoStages[:1],
			buckets: steady(100*megabit, 4500*time.Millisecond),
			covered: 4500 * time.Millisecond,
			want:    []StageResult{{Connections: 4, OpenedConnections: 4, BitsPerSecond: 100 * megabit, Samples: repeated(100*megabit, 2)}},
		},
		"last stage at 75% of a duration that ends inside a bucket": {
			stages:  twoStages,
			buckets: steady(100*megabit, 9700*time.Millisecond),
			covered: 9750 * time.Millisecond,
			want: []StageResult{
				{Connections: 4, OpenedConnections: 4, BitsPerSecond: 100 * megabit, Samples: repeated(100*megabit, 4)},
				{Connections: 8, OpenedConnections: 7, BitsPerSecond: 100 * megabit, Samples: repeated(100*megabit, 2)},
			},
		},
		"last stage under 75% is dropped": {
			stages:  twoStages,
			buckets: steady(100*megabit, 9700*time.Millisecond),
			covered: 9749 * time.Millisecond,
			want:    []StageResult{{Connections: 4, OpenedConnections: 4, BitsPerSecond: 100 * megabit, Samples: repeated(100*megabit, 4)}},
		},
		"capped from 95% of the limit": {
			stages:  twoStages,
			buckets: joined(steady(940*megabit, 6*time.Second), steady(950*megabit, 5*time.Second)),
			covered: 11 * time.Second,
			want: []StageResult{
				{Connections: 4, OpenedConnections: 4, BitsPerSecond: 940 * megabit, Samples: repeated(940*megabit, 4)},
				{Connections: 8, OpenedConnections: 7, BitsPerSecond: 950 * megabit, Capped: true, Samples: repeated(950*megabit, 4)},
			},
		},
		"stages that don't line up with buckets": {
			stages:  []Stage{{Connections: 4, DurationMs: 1150, WarmupMs: 50}},
			buckets: steady(80*megabit, 1200*time.Millisecond),
			covered: 1200 * time.Millisecond,
			want:    []StageResult{{Connections: 4, OpenedConnections: 4, BitsPerSecond: 80 * megabit, Samples: repeated(80*megabit, 1)}},
		},
		"nothing arrived": {stages: twoStages, want: []StageResult{}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			got := Run{
				Stages:           tc.stages,
				MaxBitsPerSecond: gigabit,
				Opened:           []int{4, 7},
				Buckets:          tc.buckets,
				Covered:          tc.covered,
			}.Results()
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("got  %+v\nwant %+v", got, tc.want)
			}
		})
	}
}

package speedtest

import (
	"slices"
	"testing"
	"testing/synctest"
	"time"
)

func TestMeter_CountsIntoBucketsFromTheFirstByte(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := newMeter(time.Second)
		time.Sleep(time.Minute)

		m.add(10)
		time.Sleep(99 * time.Millisecond)
		m.add(5)
		time.Sleep(time.Millisecond)
		m.add(7)
		time.Sleep(200 * time.Millisecond)
		m.add(1)

		if counts := m.bucketsUntil(450 * time.Millisecond); !slices.Equal(counts, []int64{15, 7, 0, 1, 0}) {
			t.Errorf("unexpected buckets: %v", counts)
		}
		if m.total() != 23 {
			t.Errorf("unexpected total: %d", m.total())
		}
	})
}

func TestMeter_IgnoresBytesAfterItsCapacity(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := newMeter(200 * time.Millisecond)
		m.add(1)
		time.Sleep(time.Second)
		m.add(1)

		if counts := m.bucketsUntil(time.Second); !slices.Equal(counts, []int64{1, 0}) {
			t.Errorf("unexpected buckets: %v", counts)
		}
	})
}

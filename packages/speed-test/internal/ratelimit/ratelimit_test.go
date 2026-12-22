package ratelimit

import (
	"math"
	"sync"
	"testing"
	"time"
)

const chunk = 256 << 10

func chunkTime(bitsPerSecond int64) time.Duration {
	return time.Duration(float64(chunk) * 8 / float64(bitsPerSecond) * float64(time.Second))
}

func TestSlowTrafficNeverWaitsForAFastLimit(t *testing.T) {
	limiter := New(10_000_000_000)
	for now := time.Second; now < 20*time.Second; now += chunkTime(20_000_000) {
		if wait := limiter.reserveAt(now, chunk); wait != 0 {
			t.Fatalf("waited %s at %s", wait, now)
		}
	}
}

func TestHoldsTheRateAtTheLimit(t *testing.T) {
	for _, bitsPerSecond := range []int64{20_000_000, 1_000_000_000, 10_000_000_000} {
		limiter := New(bitsPerSecond)
		now, sent := time.Second, 0
		for now < 11*time.Second {
			now += limiter.reserveAt(now, chunk)
			sent += chunk
		}
		got := float64(sent) * 8 / 10
		if math.Abs(got/float64(bitsPerSecond)-1) > 0.01 {
			t.Errorf("limit %d let through %.0f bit/s", bitsPerSecond, got)
		}
	}
}

func TestLateTimersDoNotLoseThroughput(t *testing.T) {
	const bitsPerSecond = 10_000_000_000
	limiter := New(bitsPerSecond)
	now, sent := time.Second, 0
	for now < 11*time.Second {
		if wait := limiter.reserveAt(now, chunk); wait > 0 {
			now += wait + 2*time.Millisecond
		}
		sent += chunk
	}
	if got := float64(sent) * 8 / 10 / bitsPerSecond; math.Abs(got-1) > 0.01 {
		t.Errorf("reached %.3f of the limit", got)
	}
}

func TestConcurrentReservationsAreAllPaidFor(t *testing.T) {
	const workers, each = 16, 1000
	limiter := New(1_000_000_000)

	var wg sync.WaitGroup
	for range workers {
		wg.Go(func() {
			for range each {
				limiter.reserveAt(time.Second, chunk)
			}
		})
	}
	wg.Wait()

	want := time.Second - burst + workers*each*chunkTime(1_000_000_000)
	if got := time.Duration(limiter.paidUntil.Load()); (got - want).Abs() > time.Millisecond {
		t.Errorf("booked until %s, want %s", got, want)
	}
}

func BenchmarkReserve(b *testing.B) {
	limiter := New(1 << 60)
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			limiter.Reserve(chunk)
		}
	})
}

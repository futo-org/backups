package ratelimit

import (
	"sync/atomic"
	"time"
)

// Unused time that may be caught up on. It has to cover late timers and a throttled CPU, or a test at the limit reads
// below it.
const burst = 20 * time.Millisecond

type Limiter struct {
	bitsPerSecond int64
	epoch         time.Time
	paidUntil     atomic.Int64
}

func New(bitsPerSecond int64) *Limiter {
	return &Limiter{bitsPerSecond: bitsPerSecond, epoch: time.Now()}
}

func (l *Limiter) Reserve(n int) time.Duration {
	return l.reserveAt(time.Since(l.epoch), n)
}

// Refund takes back a reservation for bytes that were never sent. What others already wait for does not get shorter.
func (l *Limiter) Refund(n int) {
	l.paidUntil.Add(-l.cost(n))
}

func (l *Limiter) cost(n int) int64 {
	return int64(float64(n) * 8 / float64(l.bitsPerSecond) * float64(time.Second))
}

func (l *Limiter) reserveAt(now time.Duration, n int) time.Duration {
	cost := l.cost(n)
	for {
		paidUntil := l.paidUntil.Load()
		next := max(paidUntil, int64(now-burst)) + cost
		if l.paidUntil.CompareAndSwap(paidUntil, next) {
			return max(0, time.Duration(next)-now)
		}
	}
}

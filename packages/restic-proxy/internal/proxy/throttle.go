package proxy

import (
	"sync/atomic"
	"time"

	"golang.org/x/time/rate"
)

const throttleBurstDivisor = 10

type throttle struct {
	limiter *rate.Limiter
	window  *window
	retired chan struct{}
}

func newThrottle(bytesPerSec int, quietHours string) (*throttle, error) {
	if bytesPerSec <= 0 {
		return nil, nil
	}

	quiet, err := parseWindow(quietHours)
	if err != nil {
		return nil, err
	}

	burst := max(bytesPerSec/throttleBurstDivisor, copyBufferSize)

	return &throttle{limiter: rate.NewLimiter(rate.Limit(bytesPerSec), burst), window: quiet, retired: make(chan struct{})}, nil
}

func replace(current *atomic.Pointer[throttle], next *throttle) {
	if previous := current.Swap(next); previous != nil {
		close(previous.retired)
	}
}

func (limit *throttle) active(now time.Time) bool {
	if limit == nil {
		return false
	}

	return !limit.window.contains(now.Hour()*60 + now.Minute())
}

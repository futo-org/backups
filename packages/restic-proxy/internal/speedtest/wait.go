package speedtest

import (
	"context"
	"time"

	"github.com/rs/zerolog/log"
)

type retryPolicy struct {
	attempt time.Duration
	pause   time.Duration
	giveUp  time.Duration
}

func retry[T any](ctx context.Context, policy retryPolicy, call func(context.Context) (T, error)) (T, error) {
	deadline := time.Now().Add(policy.giveUp)
	for {
		attempt, cancel := context.WithTimeout(ctx, policy.attempt)
		value, err := call(attempt)
		cancel()
		if err == nil || !transient(err) || time.Now().Add(policy.pause).After(deadline) {
			return value, err
		}

		log.Warn().Err(err).Msg("Speed test request failed, retrying")
		if !sleep(ctx, policy.pause) {
			return value, err
		}
	}
}

type outcome[T any] struct {
	value T
	err   error
}

func inBackground[T any](call func() (T, error)) <-chan outcome[T] {
	outcomes := make(chan outcome[T], 1)
	go func() {
		value, err := call()
		outcomes <- outcome[T]{value, err}
	}()
	return outcomes
}

func sleep(ctx context.Context, duration time.Duration) bool {
	timer := time.NewTimer(duration)
	defer timer.Stop()

	select {
	case <-timer.C:
		return ctx.Err() == nil
	case <-ctx.Done():
		return false
	}
}

func outlive(parent context.Context, grace time.Duration) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(context.WithoutCancel(parent))
	stop := context.AfterFunc(parent, func() { time.AfterFunc(grace, cancel) })
	return ctx, func() {
		stop()
		cancel()
	}
}

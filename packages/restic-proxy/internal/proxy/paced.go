package proxy

import (
	"context"
	"io"
	"net/http"
	"sync/atomic"
	"time"
)

type paced struct {
	io.ReadCloser
	ctx      context.Context
	throttle *atomic.Pointer[throttle]
}

func pace(ctx context.Context, body io.ReadCloser, current *atomic.Pointer[throttle]) io.ReadCloser {
	if body == nil || body == http.NoBody {
		return body
	}

	return paced{ReadCloser: body, ctx: ctx, throttle: current}
}

func (reader paced) Read(buffer []byte) (int, error) {
	limit := reader.throttle.Load()
	if !limit.active(time.Now()) {
		return reader.ReadCloser.Read(buffer)
	}

	read, err := reader.ReadCloser.Read(buffer[:min(len(buffer), limit.limiter.Burst())])
	if read > 0 {
		if waited := reader.wait(limit, read); waited != nil {
			return read, waited
		}
	}

	return read, err
}

func (reader paced) wait(limit *throttle, owed int) error {
	for owed > 0 {
		if err := reader.ctx.Err(); err != nil {
			return err
		}
		if !limit.active(time.Now()) {
			return nil
		}

		spent := min(owed, limit.limiter.Burst())
		reservation := limit.limiter.ReserveN(time.Now(), spent)
		delay := reservation.Delay()
		if delay == 0 {
			owed -= spent
			continue
		}

		timer := time.NewTimer(delay)
		select {
		case <-timer.C:
			owed -= spent
		case <-limit.retired:
			timer.Stop()
			reservation.Cancel()
			limit = reader.throttle.Load()
		case <-reader.ctx.Done():
			timer.Stop()
			reservation.Cancel()
			return reader.ctx.Err()
		}
	}

	return nil
}

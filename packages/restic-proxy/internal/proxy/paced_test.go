package proxy

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"sync/atomic"
	"testing"
	"time"
)

func throttled(t *testing.T, bytesPerSec int, quietHours string) *atomic.Pointer[throttle] {
	t.Helper()

	limit, err := newThrottle(bytesPerSec, quietHours)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	current := &atomic.Pointer[throttle]{}
	current.Store(limit)

	return current
}

func waitingRead(t *testing.T, current *atomic.Pointer[throttle]) (<-chan error, context.CancelFunc) {
	t.Helper()

	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)

	limit := current.Load()
	burst := limit.limiter.Burst()
	body := pace(ctx, io.NopCloser(bytes.NewReader(bytes.Repeat([]byte("x"), 2*burst))), current)
	if _, err := io.ReadFull(body, make([]byte, burst)); err != nil {
		t.Fatalf("read the burst: %v", err)
	}

	done := make(chan error, 1)
	go func() {
		n, err := body.Read(make([]byte, burst))
		if err == nil && n != burst {
			err = io.ErrUnexpectedEOF
		}
		done <- err
	}()

	deadline := time.Now().Add(5 * time.Second)
	for limit.limiter.Tokens() >= -float64(burst)/2 {
		if time.Now().After(deadline) {
			t.Fatal("expected the read past the burst to wait for the limiter")
		}
		time.Sleep(time.Millisecond)
	}

	return done, cancel
}

func released(t *testing.T, done <-chan error) error {
	t.Helper()

	select {
	case err := <-done:
		return err
	case <-time.After(time.Second):
		t.Fatal("expected the waiting read to be released within a second")
		return nil
	}
}

func TestPace_LeavesMissingBodiesAlone(t *testing.T) {
	current := throttled(t, 1024, "")

	if pace(t.Context(), nil, current) != nil {
		t.Error("expected a nil body to stay nil")
	}
	if pace(t.Context(), http.NoBody, current) != http.NoBody {
		t.Error("expected http.NoBody to stay http.NoBody so the transport still sees an empty body")
	}
}

func TestPaced_SpendsTheBurstWithoutWaiting(t *testing.T) {
	current := throttled(t, 200_000, "")
	payload := bytes.Repeat([]byte("x"), current.Load().limiter.Burst())

	started := time.Now()
	read, err := io.ReadAll(pace(t.Context(), io.NopCloser(bytes.NewReader(payload)), current))
	elapsed := time.Since(started)

	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if len(read) != len(payload) {
		t.Fatalf("expected %d bytes, got %d", len(payload), len(read))
	}
	if elapsed > 50*time.Millisecond {
		t.Errorf("expected the burst to be spent without waiting, took %s", elapsed)
	}
}

func TestPaced_SlowsReadsBeyondTheBurstToTheLimit(t *testing.T) {
	const bytesPerSec = 200_000

	current := throttled(t, bytesPerSec, "")
	burst := current.Load().limiter.Burst()
	payload := bytes.Repeat([]byte("x"), 3*burst)
	expected := time.Duration(len(payload)-burst) * time.Second / bytesPerSec

	started := time.Now()
	read, err := io.ReadAll(pace(t.Context(), io.NopCloser(bytes.NewReader(payload)), current))
	elapsed := time.Since(started)

	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if len(read) != len(payload) {
		t.Fatalf("expected %d bytes, got %d", len(payload), len(read))
	}
	if elapsed < expected*8/10 {
		t.Errorf("expected about %s of pacing, took %s", expected, elapsed)
	}
}

func TestPaced_StartsSlowingDownWhenALimitIsSet(t *testing.T) {
	const bytesPerSec = 200_000

	current := &atomic.Pointer[throttle]{}
	limit := throttled(t, bytesPerSec, "").Load()
	burst := limit.limiter.Burst()
	payload := bytes.Repeat([]byte("x"), 4*burst)
	body := pace(t.Context(), io.NopCloser(bytes.NewReader(payload)), current)

	if _, err := io.ReadAll(io.LimitReader(body, int64(burst))); err != nil {
		t.Fatalf("read before the limit: %v", err)
	}

	replace(current, limit)
	expected := time.Duration(len(payload)-2*burst) * time.Second / bytesPerSec

	started := time.Now()
	read, err := io.ReadAll(body)
	elapsed := time.Since(started)

	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if len(read) != len(payload)-burst {
		t.Fatalf("expected %d bytes, got %d", len(payload)-burst, len(read))
	}
	if elapsed < expected*8/10 {
		t.Errorf("expected the new limit to pace the rest of the body for about %s, took %s", expected, elapsed)
	}
}

func TestPaced_LeavesReadsAloneInsideTheQuietHours(t *testing.T) {
	current := throttled(t, 1024, "00:00-00:00")
	payload := bytes.Repeat([]byte("x"), 4*current.Load().limiter.Burst())

	started := time.Now()
	read, err := io.ReadAll(pace(t.Context(), io.NopCloser(bytes.NewReader(payload)), current))
	elapsed := time.Since(started)

	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if len(read) != len(payload) {
		t.Fatalf("expected %d bytes, got %d", len(payload), len(read))
	}
	if elapsed > 100*time.Millisecond {
		t.Errorf("expected reads inside the quiet hours to go unpaced, took %s", elapsed)
	}
}

func TestPaced_StopsSlowingDownWhenTheLimitIsLifted(t *testing.T) {
	const bytesPerSec = 20_000

	current := throttled(t, bytesPerSec, "")
	burst := current.Load().limiter.Burst()
	payload := bytes.Repeat([]byte("x"), 4*burst)
	body := pace(t.Context(), io.NopCloser(bytes.NewReader(payload)), current)

	if _, err := io.ReadAll(io.LimitReader(body, int64(burst))); err != nil {
		t.Fatalf("read the burst: %v", err)
	}

	replace(current, nil)

	started := time.Now()
	read, err := io.ReadAll(body)
	elapsed := time.Since(started)

	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if len(read) != len(payload)-burst {
		t.Fatalf("expected %d bytes, got %d", len(payload)-burst, len(read))
	}
	if elapsed > 100*time.Millisecond {
		t.Errorf("expected the lifted limit to stop the pacing, took %s", elapsed)
	}
}

func TestPaced_ReleasesAPendingWaitWhenTheLimitIsLifted(t *testing.T) {
	current := throttled(t, 1024, "")
	done, _ := waitingRead(t, current)

	replace(current, nil)

	if err := released(t, done); err != nil {
		t.Errorf("expected the lifted limit to let the read finish, got %v", err)
	}
}

func TestPaced_ReleasesAPendingWaitWhenTheLimitIsRaised(t *testing.T) {
	current := throttled(t, 1024, "")
	done, _ := waitingRead(t, current)

	replace(current, throttled(t, 100<<20, "").Load())

	if err := released(t, done); err != nil {
		t.Errorf("expected the raised limit to let the read finish, got %v", err)
	}
}

func TestPaced_SplitsAPendingReadAcrossTheSmallerBurst(t *testing.T) {
	const bytesPerSec = 6 * copyBufferSize
	current := throttled(t, 30*copyBufferSize, "")
	current.Load().limiter.SetLimit(1024)
	lower := throttled(t, bytesPerSec, "").Load()
	pendingBytes := current.Load().limiter.Burst()
	burst := lower.limiter.Burst()
	if pendingBytes <= burst {
		t.Fatal("the pending read must be larger than the new burst")
	}
	done, _ := waitingRead(t, current)

	started := time.Now()
	replace(current, lower)

	if err := released(t, done); err != nil {
		t.Fatalf("expected all %d pending bytes, got %v", pendingBytes, err)
	}
	expected := time.Duration(pendingBytes-burst) * time.Second / bytesPerSec
	if elapsed := time.Since(started); elapsed < expected*8/10 {
		t.Errorf("expected the remaining reservations to take about %s, took %s", expected, elapsed)
	}
}

func TestPaced_StopsAPendingWaitWhenTheRequestIsCancelled(t *testing.T) {
	current := throttled(t, 1024, "")
	done, cancel := waitingRead(t, current)

	cancel()

	if err := released(t, done); err == nil {
		t.Error("expected a cancelled request to stop the waiting read")
	}
}

func TestPaced_StopsWaitingWhenTheRequestIsCancelled(t *testing.T) {
	current := throttled(t, 1, "")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()

	payload := bytes.Repeat([]byte("x"), 2*current.Load().limiter.Burst())
	_, err := io.ReadAll(pace(ctx, io.NopCloser(bytes.NewReader(payload)), current))

	if err == nil {
		t.Error("expected a cancelled request to stop the read")
	}
}

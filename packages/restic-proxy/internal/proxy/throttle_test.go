package proxy

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func at(t *testing.T, clock string) time.Time {
	t.Helper()
	parsed, err := time.Parse("15:04", clock)
	if err != nil {
		t.Fatalf("parse %s: %v", clock, err)
	}
	return parsed
}

func TestNewThrottle_RejectsUnparseableQuietHours(t *testing.T) {
	if _, err := newThrottle(1024, "ten-six"); err == nil {
		t.Error("expected unparseable quiet hours to be rejected")
	}
}

func TestNewThrottle_BurstCoversAWholeCopyBuffer(t *testing.T) {
	limit, err := newThrottle(1024, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if limit.limiter.Burst() < copyBufferSize {
		t.Errorf("expected a burst of at least %d, got %d", copyBufferSize, limit.limiter.Burst())
	}
}

func TestThrottle_AppliesOnlyOutsideTheQuietHours(t *testing.T) {
	cases := []struct {
		name       string
		quietHours string
		clock      string
		want       bool
	}{
		{name: "no window throttles all day", quietHours: "", clock: "13:00", want: true},
		{name: "a window covering the whole day never throttles", quietHours: "06:00-06:00", clock: "13:00", want: false},
		{name: "inside the quiet hours", quietHours: "22:00-06:00", clock: "23:30", want: false},
		{name: "outside the quiet hours", quietHours: "22:00-06:00", clock: "12:00", want: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			limit, err := newThrottle(1024, tc.quietHours)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if limit.active(at(t, tc.clock)) != tc.want {
				t.Errorf("expected active %v at %s", tc.want, tc.clock)
			}
		})
	}
}

func TestServeHTTP_SlowsAnUploadInFlightWhenALimitIsSet(t *testing.T) {
	const bytesPerSec = 200_000
	const head = 2 * copyBufferSize
	const rest = 6 * copyBufferSize

	received := make(chan int64, 1)
	backend := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		read, _ := io.Copy(io.Discard, request.Body)
		received <- read
		writer.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(backend.Close)

	handler, proxy := newProxy(t, newAPI(t, backend.URL, http.StatusCreated, nil))
	body, writer := io.Pipe()
	t.Cleanup(func() { _ = writer.Close() })
	statuses := uploadInBackground(proxy, body)

	if _, err := writer.Write(make([]byte, head)); err != nil {
		t.Fatalf("write before the limit: %v", err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for handler.Uploaded() < head {
		if time.Now().After(deadline) {
			t.Fatalf("the proxy read only %d bytes of the upload before the limit, expected %d", handler.Uploaded(), head)
		}
		time.Sleep(time.Millisecond)
	}

	if err := handler.Throttle(bytesPerSec, ""); err != nil {
		t.Fatalf("throttle: %v", err)
	}
	burst := handler.throttle.Load().limiter.Burst()
	expected := time.Duration(rest-burst-copyBufferSize) * time.Second / bytesPerSec

	started := time.Now()
	go func() {
		_, _ = writer.Write(make([]byte, rest))
		_ = writer.Close()
	}()
	status := <-statuses
	elapsed := time.Since(started)

	if status != http.StatusOK {
		t.Fatalf("expected 200, got %d", status)
	}
	if read := <-received; read != head+rest {
		t.Fatalf("expected the backend to receive %d bytes, got %d", head+rest, read)
	}
	if elapsed < expected*8/10 {
		t.Errorf("expected the new limit to pace the rest of the upload for about %s, took %s", expected, elapsed)
	}
}

func TestServeHTTP_ReleasesAWaitingUploadWhenTheLimitIsLifted(t *testing.T) {
	const head = copyBufferSize
	const rest = 4 * copyBufferSize

	received := make(chan int64, 1)
	backend := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		read, _ := io.Copy(io.Discard, request.Body)
		received <- read
		writer.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(backend.Close)

	handler, proxy := newProxy(t, newAPI(t, backend.URL, http.StatusCreated, nil))
	body, writer := io.Pipe()
	t.Cleanup(func() { _ = writer.Close() })
	statuses := uploadInBackground(proxy, body)

	if _, err := writer.Write(make([]byte, head)); err != nil {
		t.Fatalf("write before the limit: %v", err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for handler.Uploaded() < head {
		if time.Now().After(deadline) {
			t.Fatalf("the proxy read only %d bytes of the upload before the limit, expected %d", handler.Uploaded(), head)
		}
		time.Sleep(time.Millisecond)
	}

	if err := handler.Throttle(1024, ""); err != nil {
		t.Fatalf("throttle: %v", err)
	}
	limit := handler.throttle.Load()
	go func() {
		_, _ = writer.Write(make([]byte, rest))
		_ = writer.Close()
	}()

	for limit.limiter.Tokens() >= 0 {
		if time.Now().After(deadline) {
			t.Fatal("expected the upload past the burst to wait for the limiter")
		}
		time.Sleep(time.Millisecond)
	}

	if err := handler.Throttle(0, ""); err != nil {
		t.Fatalf("lift the throttle: %v", err)
	}

	select {
	case status := <-statuses:
		if status != http.StatusOK {
			t.Fatalf("expected 200, got %d", status)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("expected lifting the limit to let the waiting upload finish within two seconds")
	}
	if read := <-received; read != head+rest {
		t.Errorf("expected the backend to receive %d bytes, got %d", head+rest, read)
	}
}

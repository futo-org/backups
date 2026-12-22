package handlers

import (
	"bytes"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"speed-test/internal/measure"

	"github.com/rs/zerolog/hlog"
)

var shortStage = []measure.Stage{{Connections: 1, DurationMs: 1000, WarmupMs: 200}}

func TestRequestChecks(t *testing.T) {
	srv := startService(t, newFakeYuccaAPI(t, 30*time.Second), 10_000_000_000)
	up := newClient(t, srv.url, measure.Upload, shortStage, 1_000_000_000, nil)
	down := newClient(t, srv.url, measure.Download, shortStage, 1_000_000_000, nil)
	up.start()
	down.start()

	cases := map[string]struct {
		client *client
		method string
		path   string
		body   int
		want   int
	}{
		"upload":                           {up, http.MethodPost, "/v1/upload", 1000, http.StatusNoContent},
		"upload over 16 MiB":               {up, http.MethodPost, "/v1/upload", maxPieceBytes + 1, http.StatusRequestEntityTooLarge},
		"upload token on download":         {up, http.MethodGet, "/v1/download?bytes=1", 0, http.StatusForbidden},
		"download":                         {down, http.MethodGet, "/v1/download?bytes=1", 0, http.StatusOK},
		"download token on upload":         {down, http.MethodPost, "/v1/upload", 1, http.StatusForbidden},
		"download without a size":          {down, http.MethodGet, "/v1/download", 0, http.StatusBadRequest},
		"download of nothing":              {down, http.MethodGet, "/v1/download?bytes=0", 0, http.StatusBadRequest},
		"download over 16 MiB":             {down, http.MethodGet, "/v1/download?bytes=16777217", 0, http.StatusBadRequest},
		"a report that is not JSON":        {down, http.MethodPost, "/v1/finish", 10, http.StatusBadRequest},
		"no such route, with a good token": {down, http.MethodGet, "/v1/elsewhere", 0, http.StatusNotFound},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			resp, err := tc.client.request(t.Context(), tc.method, tc.path, io.LimitReader(zeros{}, int64(tc.body)), int64(tc.body))
			if err != nil {
				t.Fatal(err)
			}
			_ = resp.Body.Close()
			if resp.StatusCode != tc.want {
				t.Errorf("got %d, want %d", resp.StatusCode, tc.want)
			}
		})
	}
}

type brokenFlusher struct{ *httptest.ResponseRecorder }

func (brokenFlusher) FlushError() error { return io.ErrClosedPipe }

func TestFlushReportsFailuresBehindTheAccessLog(t *testing.T) {
	var err error
	handler := hlog.AccessHandler(func(*http.Request, int, int, time.Duration) {})(
		http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { err = flush(w) }),
	)
	handler.ServeHTTP(brokenFlusher{httptest.NewRecorder()}, httptest.NewRequest(http.MethodGet, "/", nil))
	if !errors.Is(err, io.ErrClosedPipe) {
		t.Errorf("got %v", err)
	}
}

type zeros struct{}

func (zeros) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}

func TestChunkedUploadOverTheLimit(t *testing.T) {
	srv := startService(t, newFakeYuccaAPI(t, 30*time.Second), 10_000_000_000)
	c := newClient(t, srv.url, measure.Upload, shortStage, 10_000_000_000, nil)
	c.start()
	conn := rawRequest(t, srv, fmt.Sprintf(
		"POST /v1/upload HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer %s\r\nTransfer-Encoding: chunked\r\n\r\n%x\r\n", c.token, maxPieceBytes+1))
	go func() { _, _ = io.Copy(conn, io.LimitReader(zeros{}, maxPieceBytes+1)) }()

	answer := make([]byte, 12)
	if _, err := io.ReadFull(conn, answer); err != nil || string(answer) != "HTTP/1.1 413" {
		t.Errorf("got %q, %v", answer, err)
	}
}

func TestDownloadDoesNotCompress(t *testing.T) {
	srv := startService(t, newFakeYuccaAPI(t, 30*time.Second), 10_000_000_000)
	c := newClient(t, srv.url, measure.Download, shortStage, 10_000_000_000, nil)
	c.start()
	resp, err := c.request(t.Context(), http.MethodGet, fmt.Sprintf("/v1/download?bytes=%d", maxPieceBytes), nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()

	var compressed bytes.Buffer
	gz := gzip.NewWriter(&compressed)
	n, err := io.Copy(gz, resp.Body)
	if err != nil || n != maxPieceBytes {
		t.Fatalf("read %d bytes, %v", n, err)
	}
	_ = gz.Close()
	if compressed.Len() < maxPieceBytes {
		t.Errorf("16 MiB compressed to %d bytes", compressed.Len())
	}
}

func TestReplyDelays(t *testing.T) {
	srv := startService(t, newFakeYuccaAPI(t, 30*time.Second), 10_000_000_000)
	srv.UploadReplyDelay = 300 * time.Millisecond
	srv.DownloadFirstByteDelay = 300 * time.Millisecond
	for direction, path := range map[measure.Direction]string{measure.Upload: "/v1/upload", measure.Download: "/v1/download?bytes=1"} {
		c := newClient(t, srv.url, direction, shortStage, 10_000_000_000, nil)
		c.start()
		method := http.MethodPost
		if direction == measure.Download {
			method = http.MethodGet
		}
		began := time.Now()
		if status, _ := c.call(method, path, nil); status >= 300 {
			t.Errorf("%s: %d", path, status)
		}
		if took := time.Since(began); took < 300*time.Millisecond {
			t.Errorf("%s answered after %s", path, took)
		}
	}
}

func TestParallelRequestsOverTheLargestStage(t *testing.T) {
	srv := startService(t, newFakeYuccaAPI(t, 30*time.Second), 10_000_000_000)
	c := newClient(t, srv.url, measure.Upload, shortStage, 10_000_000_000, nil)
	c.start()
	rawRequest(t, srv, fmt.Sprintf(
		"POST /v1/upload HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer %s\r\nContent-Length: 100\r\n\r\nfirst part", c.token))
	time.Sleep(100 * time.Millisecond)

	if status, _ := c.call(http.MethodPost, "/v1/upload", "second"); status != http.StatusTooManyRequests {
		t.Errorf("second upload: %d", status)
	}
	if status := c.ping(c.pingKey); status != http.StatusNoContent {
		t.Errorf("a ping must not need a place: %d", status)
	}
}

func TestPingTakesOnlyTheKeyOfARunningTest(t *testing.T) {
	srv := startService(t, newFakeYuccaAPI(t, 30*time.Second), 10_000_000_000)
	up := newClient(t, srv.url, measure.Upload, shortStage, 1_000_000_000, nil)
	down := newClient(t, srv.url, measure.Download, shortStage, 1_000_000_000, nil)
	up.start()
	down.start()
	if up.pingKey == down.pingKey {
		t.Error("two tests share a ping key")
	}

	for name, tc := range map[string]struct {
		key  string
		want int
	}{
		"no key":         {"", http.StatusUnauthorized},
		"an unknown key": {"nope", http.StatusConflict},
		"the token":      {up.token, http.StatusConflict},
	} {
		if status := up.ping(tc.key); status != tc.want {
			t.Errorf("%s: %d", name, status)
		}
	}
}

func TestRejectsBadTokens(t *testing.T) {
	srv := startService(t, newFakeYuccaAPI(t, 30*time.Second), 10_000_000_000)
	for name, header := range map[string]string{"missing": "", "garbage": "Bearer nope"} {
		req, _ := http.NewRequest(http.MethodPost, srv.url+"/v1/start", strings.NewReader(""))
		req.Header.Set("Authorization", header)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized {
			t.Errorf("%s: %d", name, resp.StatusCode)
		}
	}
}

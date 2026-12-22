package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"hybridjwt"
	"speed-test/internal/auth"
	"speed-test/internal/measure"
	"speed-test/internal/session"
	"speed-test/internal/yuccaapi"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/rs/zerolog"
)

const testUser = "00000000-0000-0000-0000-000000000001"

var testKey, _ = hybridjwt.GenerateKey()

func init() { zerolog.SetGlobalLevel(zerolog.Disabled) }

type finishBody struct {
	Direction measure.Direction `json:"direction"`
	Completed bool              `json:"completed"`
	Result    *yuccaapi.Result  `json:"result"`
}

type fakeYuccaAPI struct {
	*httptest.Server
	lease    time.Duration
	finishes chan finishBody
}

func newFakeYuccaAPI(t testing.TB, lease time.Duration) *fakeYuccaAPI {
	api := &fakeYuccaAPI{lease: lease, finishes: make(chan finishBody, 16)}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/internal/speed-tests/{id}/start", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]int64{"leaseMs": api.lease.Milliseconds()})
	})
	mux.HandleFunc("POST /api/internal/speed-tests/{id}/finish", func(w http.ResponseWriter, r *http.Request) {
		var body finishBody
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("undecodable finish: %v", err)
		}
		api.finishes <- body
		w.WriteHeader(http.StatusNoContent)
	})
	api.Server = httptest.NewServer(mux)
	t.Cleanup(api.Close)
	return api
}

func (a *fakeYuccaAPI) expectFinish(t testing.TB) finishBody {
	t.Helper()
	select {
	case body := <-a.finishes:
		return body
	case <-time.After(10 * time.Second):
		t.Fatal("yucca-api was never told how the test ended")
		return finishBody{}
	}
}

type service struct {
	*Server
	url string
}

func startService(t testing.TB, api *fakeYuccaAPI, maxBitsPerSecond int64) *service {
	t.Helper()
	var metrics *Metrics
	srv := &Server{
		JWTKeys:                auth.Keys{Hybrid: testKey.Public()},
		Tests:                  session.NewRegistry(yuccaapi.NewClient(api.URL+"/api", "secret"), maxBitsPerSecond, metrics.RecordOutcome),
		UploadReplyDelay:       60 * time.Millisecond,
		DownloadFirstByteDelay: 40 * time.Millisecond,
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	httpSrv := srv.HTTPServer("")
	go func() { _ = httpSrv.Serve(listener) }()
	t.Cleanup(func() { _ = httpSrv.Close() })
	return &service{Server: srv, url: "http://" + listener.Addr().String()}
}

func makeToken(t testing.TB, direction measure.Direction, maxBitsPerSecond int64, stages []measure.Stage) string {
	t.Helper()
	token, err := jwt.NewWithClaims(hybridjwt.SigningMethod, jwt.MapClaims{
		"aud":              auth.Audience,
		"sub":              testUser,
		"sid":              uuid.NewString(),
		"dir":              direction,
		"maxBitsPerSecond": maxBitsPerSecond,
		"stages":           stages,
		"exp":              jwt.NewNumericDate(time.Now().Add(time.Hour)),
	}).SignedString(testKey)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

// line is the client's internet connection: everything it sends or receives, over all of its connections, takes turns.
type line struct {
	bitsPerSecond float64
	mu            sync.Mutex
	freeAt        time.Time
}

func (l *line) carry(n int) {
	l.mu.Lock()
	now := time.Now()
	if earliest := now.Add(-10 * time.Millisecond); l.freeAt.Before(earliest) {
		l.freeAt = earliest
	}
	l.freeAt = l.freeAt.Add(time.Duration(float64(n) * 8 / l.bitsPerSecond * float64(time.Second)))
	wait := l.freeAt.Sub(now)
	l.mu.Unlock()
	time.Sleep(wait)
}

type shapedConn struct {
	net.Conn
	line *line
}

const shapedPacket = 4 << 10

func (c shapedConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p[:min(len(p), shapedPacket)])
	c.line.carry(n)
	return n, err
}

func (c shapedConn) Write(p []byte) (int, error) {
	written := 0
	for written < len(p) {
		packet := p[written:min(written+shapedPacket, len(p))]
		c.line.carry(len(packet))
		n, err := c.Conn.Write(packet)
		written += n
		if err != nil {
			return written, err
		}
	}
	return written, nil
}

// client follows the timing rules a real client does.
type client struct {
	t         testing.TB
	url       string
	token     string
	pingKey   string
	direction measure.Direction
	stages    []measure.Stage
	http      *http.Client

	clockStarted sync.Once
	firstByte    chan struct{}
	firstByteAt  time.Time
	received     []atomic.Int64
}

func newClient(t testing.TB, url string, direction measure.Direction, stages []measure.Stage, maxBitsPerSecond int64, shape *line) *client {
	transport := &http.Transport{MaxIdleConnsPerHost: 128, WriteBufferSize: 256 << 10, ReadBufferSize: 256 << 10}
	if shape != nil {
		transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
			conn, err := (&net.Dialer{}).DialContext(ctx, network, addr)
			return shapedConn{conn, shape}, err
		}
	}
	t.Cleanup(transport.CloseIdleConnections)
	return &client{
		t: t, url: url, direction: direction, stages: stages,
		token:     makeToken(t, direction, maxBitsPerSecond, stages),
		http:      &http.Client{Transport: transport},
		firstByte: make(chan struct{}),
		received:  make([]atomic.Int64, (measure.TotalDuration(stages)+2*time.Second)/measure.BucketWidth),
	}
}

func (c *client) request(ctx context.Context, method, path string, body io.Reader, size int64) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.url+path, body)
	if err != nil {
		return nil, err
	}
	req.ContentLength = size
	req.Header.Set("Authorization", "Bearer "+c.token)
	return c.http.Do(req)
}

func (c *client) ping(key string) int {
	c.t.Helper()
	req, err := http.NewRequest(http.MethodGet, c.url+"/v1/ping", nil)
	if err != nil {
		c.t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := c.http.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	_ = resp.Body.Close()
	return resp.StatusCode
}

func (c *client) call(method, path string, payload any) (int, []byte) {
	c.t.Helper()
	body, _ := json.Marshal(payload)
	resp, err := c.request(context.Background(), method, path, bytes.NewReader(body), int64(len(body)))
	if err != nil {
		c.t.Fatalf("%s: %v", path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	answer, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, answer
}

func (c *client) start() {
	c.t.Helper()
	status, body := c.call(http.MethodPost, "/v1/start", nil)
	var started startResponse
	if err := json.Unmarshal(body, &started); status != http.StatusOK || err != nil {
		c.t.Fatalf("start: %d %s", status, body)
	}
	c.pingKey = started.PingKey
	if status := c.ping(c.pingKey); status != http.StatusNoContent {
		c.t.Fatalf("ping: %d", status)
	}
}

func (c *client) startClock() {
	c.clockStarted.Do(func() {
		c.firstByteAt = time.Now()
		close(c.firstByte)
	})
}

func (c *client) awaitFirstByte() {
	c.t.Helper()
	select {
	case <-c.firstByte:
	case <-time.After(10 * time.Second):
		c.t.Fatal("nothing was transferred")
	}
}

type pieceReader struct {
	c    *client
	left int
}

func (p *pieceReader) Read(b []byte) (int, error) {
	if p.left == 0 {
		return 0, io.EOF
	}
	p.c.startClock()
	n := copy(b[:min(len(b), p.left)], random)
	p.left -= n
	return n, nil
}

func (c *client) upload(ctx context.Context) error {
	resp, err := c.request(ctx, http.MethodPost, "/v1/upload", &pieceReader{c, maxPieceBytes}, maxPieceBytes)
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		return fmt.Errorf("upload: status %d", resp.StatusCode)
	}
	return nil
}

func (c *client) download(ctx context.Context) error {
	resp, err := c.request(ctx, http.MethodGet, fmt.Sprintf("/v1/download?bytes=%d", maxPieceBytes), nil, 0)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download: status %d", resp.StatusCode)
	}

	buffer := make([]byte, 256<<10)
	for {
		n, err := resp.Body.Read(buffer)
		if n > 0 {
			c.startClock()
			bucket := int64(time.Since(c.firstByteAt) / measure.BucketWidth)
			c.received[bucket].Add(int64(n))
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

func (c *client) transfer(ctx context.Context) {
	for ctx.Err() == nil {
		var err error
		if c.direction == measure.Upload {
			err = c.upload(ctx)
		} else {
			err = c.download(ctx)
		}
		if err != nil && ctx.Err() == nil {
			c.t.Errorf("%v", err)
			return
		}
	}
}

func (c *client) run() (int, []byte) {
	c.t.Helper()
	c.start()

	ctx, stop := context.WithCancel(context.Background())
	var workers sync.WaitGroup
	defer workers.Wait()
	defer stop()
	connections := 0
	stageStart := time.Duration(0)
	for i, stage := range c.stages {
		if i > 0 {
			c.awaitFirstByte()
			time.Sleep(time.Until(c.firstByteAt.Add(stageStart)))
		}
		for ; connections < stage.Connections; connections++ {
			workers.Go(func() { c.transfer(ctx) })
		}
		stageStart += stage.Duration()
	}
	c.awaitFirstByte()
	time.Sleep(time.Until(c.firstByteAt.Add(stageStart + 200*time.Millisecond)))
	stop()
	workers.Wait()

	report := map[string]any{"rttMs": 0.1, "jitterMs": 0.1, "loadedRttMs": 0.2}
	if c.direction == measure.Download {
		var counts []int64
		for i := range c.received {
			if count := c.received[i].Load(); count > 0 {
				counts = append(counts, make([]int64, i-len(counts))...)
				counts = append(counts, count)
			}
		}
		report["receivedBytes"] = counts
	}
	return c.call(http.MethodPost, "/v1/finish", report)
}

func (c *client) mustRun() finishResponse {
	c.t.Helper()
	status, body := c.run()
	if status != http.StatusOK {
		c.t.Fatalf("finish: %d %s", status, body)
	}
	var result finishResponse
	if err := json.Unmarshal(body, &result); err != nil {
		c.t.Fatal(err)
	}
	return result
}

func TestShapedLineReadsWithinFivePercent(t *testing.T) {
	stages := []measure.Stage{
		{Connections: 4, DurationMs: 2000, WarmupMs: 500},
		{Connections: 8, DurationMs: 2000, WarmupMs: 500},
	}
	for _, direction := range measure.Directions {
		for _, megabits := range []int64{20, 100} {
			t.Run(fmt.Sprintf("%s at %d Mbit/s", direction, megabits), func(t *testing.T) {
				t.Parallel()
				api := newFakeYuccaAPI(t, 30*time.Second)
				srv := startService(t, api, 10_000_000_000)
				speed := float64(megabits) * 1e6

				result := newClient(t, srv.url, direction, stages, 10_000_000_000, &line{bitsPerSecond: speed}).mustRun()

				if len(result.Stages) != len(stages) {
					t.Fatalf("got %+v", result)
				}
				for i, stage := range result.Stages {
					if off := float64(stage.BitsPerSecond)/speed - 1; off > 0.05 || off < -0.05 {
						t.Errorf("stage %d read %.2f Mbit/s, %+.1f%% off", i, float64(stage.BitsPerSecond)/1e6, off*100)
					}
					if stage.OpenedConnections != stages[i].Connections || stage.Capped || len(stage.Samples) != 1 {
						t.Errorf("stage %d: %+v", i, stage)
					}
				}

				finish := api.expectFinish(t)
				if !finish.Completed || finish.Direction != direction || finish.Result.MaxBitsPerSecond != 10_000_000_000 {
					t.Errorf("yucca-api was told %+v", finish)
				}
			})
		}
	}
}

func TestSpeedLimitCapsAFastClient(t *testing.T) {
	const limit = 200_000_000
	stages := []measure.Stage{{Connections: 128, DurationMs: 2000, WarmupMs: 500}}
	for _, direction := range measure.Directions {
		t.Run(string(direction), func(t *testing.T) {
			t.Parallel()
			srv := startService(t, newFakeYuccaAPI(t, 30*time.Second), 10_000_000_000)
			began := time.Now()
			result := newClient(t, srv.url, direction, stages, limit, nil).mustRun()
			took := time.Since(began)

			stage := result.Stages[0]
			if !stage.Capped || stage.OpenedConnections != 128 || result.MaxBitsPerSecond != limit {
				t.Errorf("got %+v", result)
			}
			if moved := float64(srv.Tests.Traffic(direction).Total()) * 8 / took.Seconds(); moved > limit*1.05 {
				t.Errorf("moved %.0f bit/s", moved)
			}
		})
	}
}

func rawRequest(t *testing.T, srv *service, request string) *net.TCPConn {
	t.Helper()
	conn, err := net.Dial("tcp", strings.TrimPrefix(srv.url, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if _, err := io.WriteString(conn, request); err != nil {
		t.Fatal(err)
	}
	return conn.(*net.TCPConn)
}

func TestDeadlineCutsOffAStuckClient(t *testing.T) {
	stages := []measure.Stage{{Connections: 4, DurationMs: 6000, WarmupMs: 2000}}
	const lease = 3 * time.Second

	t.Run("upload that stopped sending", func(t *testing.T) {
		t.Parallel()
		api := newFakeYuccaAPI(t, lease)
		srv := startService(t, api, 10_000_000_000)
		c := newClient(t, srv.url, measure.Upload, stages, 10_000_000_000, nil)
		began := time.Now()
		c.start()
		conn := rawRequest(t, srv, fmt.Sprintf(
			"POST /v1/upload HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer %s\r\nContent-Length: %d\r\n\r\nonly this", c.token, maxPieceBytes))

		if finish := api.expectFinish(t); finish.Completed {
			t.Errorf("yucca-api was told %+v", finish)
		}
		if took := time.Since(began); took < lease-2*time.Second-100*time.Millisecond || took > lease-1500*time.Millisecond {
			t.Errorf("ended after %s, want 2 s before the %s lease does", took, lease)
		}
		answer, err := io.ReadAll(conn)
		if err != nil || !strings.HasPrefix(string(answer), "HTTP/1.1 409") {
			t.Errorf("got %q, %v", answer, err)
		}
	})

	t.Run("download that stopped reading", func(t *testing.T) {
		t.Parallel()
		api := newFakeYuccaAPI(t, lease)
		srv := startService(t, api, 10_000_000_000)
		c := newClient(t, srv.url, measure.Download, stages, 10_000_000_000, nil)
		began := time.Now()
		c.start()
		conn := rawRequest(t, srv, fmt.Sprintf(
			"GET /v1/download?bytes=%d HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer %s\r\n\r\n", maxPieceBytes, c.token))

		if finish := api.expectFinish(t); finish.Completed {
			t.Errorf("yucca-api was told %+v", finish)
		}
		if took := time.Since(began); took > lease-1500*time.Millisecond {
			t.Errorf("ended after %s, want 2 s before the %s lease does", took, lease)
		}
		if n, err := io.Copy(io.Discard, conn); err == nil || n >= maxPieceBytes {
			t.Errorf("read %d bytes, %v; want a reset part way through", n, err)
		}
	})
}

func TestDeadlineCutsOffADownloadWaitingForItsRequestBody(t *testing.T) {
	stages := []measure.Stage{{Connections: 4, DurationMs: 6000, WarmupMs: 2000}}
	api := newFakeYuccaAPI(t, 3*time.Second)
	srv := startService(t, api, 10_000_000_000)
	c := newClient(t, srv.url, measure.Download, stages, 10_000_000_000, nil)
	c.start()
	conn := rawRequest(t, srv, fmt.Sprintf(
		"GET /v1/download?bytes=%d HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer %s\r\nContent-Length: 10\r\n\r\npart", maxPieceBytes, c.token))

	api.expectFinish(t)
	_ = conn.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := io.Copy(io.Discard, conn); errors.Is(err, os.ErrDeadlineExceeded) {
		t.Error("the download outlived the test")
	}
}

func TestEndedTestTakesNoMoreRequests(t *testing.T) {
	stages := []measure.Stage{{Connections: 4, DurationMs: 6000, WarmupMs: 2000}}
	api := newFakeYuccaAPI(t, 30*time.Second)
	srv := startService(t, api, 10_000_000_000)
	c := newClient(t, srv.url, measure.Upload, stages, 10_000_000_000, nil)

	for _, path := range []string{"/v1/upload", "/v1/finish"} {
		if status, _ := c.call(http.MethodPost, path, map[string]any{}); status != http.StatusConflict {
			t.Errorf("%s before the start: %d", path, status)
		}
	}

	c.start()
	if status, _ := c.call(http.MethodPost, "/v1/finish", map[string]any{}); status != http.StatusBadRequest {
		t.Errorf("finish without a measured stage: %d", status)
	}
	if finish := api.expectFinish(t); finish.Completed {
		t.Errorf("yucca-api was told %+v", finish)
	}
	if status, _ := c.call(http.MethodPost, "/v1/finish", map[string]any{}); status != http.StatusConflict {
		t.Errorf("second finish: %d", status)
	}
	if status := c.ping(c.pingKey); status != http.StatusConflict {
		t.Errorf("ping after the end: %d", status)
	}
}

func TestFinishStopsTheTraffic(t *testing.T) {
	stages := []measure.Stage{{Connections: 4, DurationMs: 1000, WarmupMs: 200}}
	api := newFakeYuccaAPI(t, 30*time.Second)
	srv := startService(t, api, 1_000_000_000)
	c := newClient(t, srv.url, measure.Download, stages, 1_000_000_000, nil)
	c.start()

	ended := make(chan error, 4)
	for range 4 {
		go func() {
			for {
				if err := c.download(context.Background()); err != nil {
					ended <- err
					return
				}
			}
		}()
	}
	time.Sleep(1200 * time.Millisecond)
	if status, body := c.call(http.MethodPost, "/v1/finish", map[string]any{"receivedBytes": make([]int, 12)}); status != http.StatusOK {
		t.Fatalf("finish: %d %s", status, body)
	}
	total := srv.Tests.Traffic(measure.Download).Total()
	for range 4 {
		select {
		case <-ended:
		case <-time.After(2 * time.Second):
			t.Fatal("a download outlived the test")
		}
	}
	if after := srv.Tests.Traffic(measure.Download).Total(); after != total {
		t.Errorf("sent %d more bytes after the finish", after-total)
	}
}

func TestCanceledDownloadsLeaveNoQueueForTheNextTest(t *testing.T) {
	const slowLimit, connections = 1_000_000, 128
	stages := []measure.Stage{{Connections: connections, DurationMs: 1000, WarmupMs: 200}}
	srv := startService(t, newFakeYuccaAPI(t, 30*time.Second), slowLimit)
	canceled := newClient(t, srv.url, measure.Download, stages, slowLimit, nil)
	canceled.start()

	ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
	defer cancel()
	var downloads sync.WaitGroup
	for range connections {
		downloads.Go(func() { _ = canceled.download(ctx) })
	}
	downloads.Wait()
	canceled.call(http.MethodPost, "/v1/finish", nil)

	next := newClient(t, srv.url, measure.Download, stages, slowLimit, nil)
	next.start()
	reading, stop := context.WithCancel(context.Background())
	defer stop()
	go func() { _ = next.download(reading) }()
	select {
	case <-next.firstByte:
	case <-time.After(3 * time.Second):
		t.Error("the next test waits for downloads that were never sent")
	}
}

func TestDrainingRefusesNewTestsAndServesRunningOnes(t *testing.T) {
	stages := []measure.Stage{{Connections: 4, DurationMs: 1000, WarmupMs: 200}}
	srv := startService(t, newFakeYuccaAPI(t, 30*time.Second), 1_000_000_000)
	ready := func() int {
		resp, err := http.Get(srv.url + readyPath)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		return resp.StatusCode
	}

	running := newClient(t, srv.url, measure.Upload, stages, 1_000_000_000, nil)
	running.start()
	srv.BeginDrain()

	if status, _ := newClient(t, srv.url, measure.Upload, stages, 1_000_000_000, nil).call(http.MethodPost, "/v1/start", nil); status != http.StatusServiceUnavailable {
		t.Errorf("new test while draining: %d", status)
	}
	if status := ready(); status != http.StatusOK {
		t.Errorf("readiness with a test running: %d", status)
	}
	running.mustRun()
	if status := ready(); status != http.StatusServiceUnavailable {
		t.Errorf("readiness once drained: %d", status)
	}
}

func BenchmarkLoopback(b *testing.B) {
	stages := []measure.Stage{{Connections: 16, DurationMs: 4000, WarmupMs: 1000}}
	const unlimited = 1_000_000_000_000
	cases := []struct {
		name       string
		directions []measure.Direction
		limit      int64
	}{
		{"upload", []measure.Direction{measure.Upload}, unlimited},
		{"download", []measure.Direction{measure.Download}, unlimited},
		{"both", measure.Directions, unlimited},
		{"both limited to 10 Gbit", measure.Directions, 10_000_000_000},
	}
	for _, bc := range cases {
		b.Run(bc.name, func(b *testing.B) {
			for b.Loop() {
				srv := startService(b, newFakeYuccaAPI(b, time.Minute), bc.limit)
				var together sync.WaitGroup
				for _, direction := range bc.directions {
					together.Go(func() {
						result := newClient(b, srv.url, direction, stages, bc.limit, nil).mustRun()
						b.ReportMetric(float64(result.Stages[0].BitsPerSecond)/1e9, string(direction)+"-Gbit/s")
					})
				}
				together.Wait()
			}
		})
	}
}

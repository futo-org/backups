package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	fakeTestId       = "3a1d3f0e-9d0c-4f5e-8f44-0a4b1f1f8a10"
	fakeSessionToken = "session-token"
	fakeBucket       = 100 * time.Millisecond
	fakeSilenceLimit = 10 * time.Second
	fakePieceBytes   = 16 << 20
)

type fakeStage struct {
	Connections int   `json:"connections"`
	DurationMs  int64 `json:"durationMs"`
	WarmupMs    int64 `json:"warmupMs"`
}

type fakeStageResult struct {
	Connections       int     `json:"connections"`
	OpenedConnections int     `json:"openedConnections"`
	BitsPerSecond     int64   `json:"bitsPerSecond"`
	Capped            bool    `json:"capped"`
	Samples           []int64 `json:"samples"`
}

type fakeMeasurement struct {
	RttMs            *float64          `json:"rttMs"`
	JitterMs         *float64          `json:"jitterMs"`
	LoadedRttMs      *float64          `json:"loadedRttMs"`
	MaxBitsPerSecond int64             `json:"maxBitsPerSecond"`
	Stages           []fakeStageResult `json:"stages"`
}

type fakeRun struct {
	started     bool
	ended       bool
	firstByte   time.Time
	buckets     []int64
	bytes       int64
	parallel    int
	maxParallel int
	peers       map[string]bool
	protocols   map[string]bool
	received    []int64
	opened      []int
}

type fakeBackend struct {
	t       *testing.T
	api     *httptest.Server
	service *httptest.Server

	serviceUrl                 string
	stages                     []fakeStage
	offeredStages              map[string][]fakeStage
	maxBitsPerSecond           int64
	connectionBytesPerSecond   int
	totalBytesPerSecond        int
	loadedPingDelay            time.Duration
	queue                      map[string]int
	interceptApi, interceptRun func(http.ResponseWriter, *http.Request) bool

	mu         sync.Mutex
	direction  string
	state      string
	waited     int
	lastPoll   time.Time
	created    map[string]any
	headers    http.Header
	deleted    chan struct{}
	runs       map[string]*fakeRun
	results    map[string]fakeMeasurement
	nextServed time.Time
}

func newFakeBackend(t *testing.T) *fakeBackend {
	t.Helper()
	backend := &fakeBackend{
		t:                t,
		stages:           []fakeStage{{Connections: 2, DurationMs: 800, WarmupMs: 300}, {Connections: 4, DurationMs: 800, WarmupMs: 300}},
		maxBitsPerSecond: 10_000_000_000,
		offeredStages:    map[string][]fakeStage{},
		queue:            map[string]int{},
		deleted:          make(chan struct{}, 10),
		runs:             map[string]*fakeRun{},
		results:          map[string]fakeMeasurement{},

		connectionBytesPerSecond: 2_000_000,
	}
	backend.api = httptest.NewUnstartedServer(http.HandlerFunc(backend.serveApi))
	backend.service = httptest.NewUnstartedServer(http.HandlerFunc(backend.serveRun))
	backend.service.Config.ConnState = func(conn net.Conn, state http.ConnState) {
		if tcp, ok := conn.(*net.TCPConn); ok && state == http.StateNew {
			// Large receive buffers would let the client run far ahead of a paced server.
			_ = tcp.SetReadBuffer(64 << 10)
		}
	}
	t.Cleanup(func() {
		for _, server := range []*httptest.Server{backend.api, backend.service} {
			server.CloseClientConnections()
			server.Close()
		}
	})
	return backend
}

func (backend *fakeBackend) start() *fakeBackend {
	backend.service.Start()
	backend.serviceUrl = backend.service.URL
	backend.api.Start()
	return backend
}

func (backend *fakeBackend) startTLS() *fakeBackend {
	backend.api.EnableHTTP2 = true
	backend.service.EnableHTTP2 = true
	backend.service.StartTLS()
	backend.serviceUrl = backend.service.URL
	backend.api.StartTLS()
	return backend
}

func (backend *fakeBackend) run(direction string) *fakeRun {
	run := backend.runs[direction]
	if run == nil {
		run = &fakeRun{peers: map[string]bool{}, protocols: map[string]bool{}}
		backend.runs[direction] = run
	}
	return run
}

func (backend *fakeBackend) waitUntil(isReached func(*fakeBackend) bool) {
	backend.t.Helper()
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		backend.mu.Lock()
		reached := isReached(backend)
		backend.mu.Unlock()
		if reached {
			return
		}
	}
	backend.t.Fatal("the test never got that far")
}

func respond(writer http.ResponseWriter, status int, body any) {
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(status)
	if body != nil {
		_ = json.NewEncoder(writer).Encode(body)
	}
}

func (backend *fakeBackend) serveApi(writer http.ResponseWriter, request *http.Request) {
	if backend.interceptApi != nil && backend.interceptApi(writer, request) {
		return
	}

	if cookie, err := request.Cookie("yucca-access-token"); err != nil || cookie.Value != fakeSessionToken {
		respond(writer, http.StatusUnauthorized, map[string]any{"statusCode": 401})
		return
	}

	backend.mu.Lock()
	defer backend.mu.Unlock()

	switch request.Method + " " + request.URL.Path {
	case "POST /api/speed-tests":
		_ = json.NewDecoder(request.Body).Decode(&backend.created)
		backend.headers = request.Header.Clone()
		backend.direction, backend.state = "upload", "queued"
		backend.lastPoll = time.Now()
		respond(writer, http.StatusCreated, backend.advance())
	case "GET /api/speed-tests/" + fakeTestId:
		if backend.state == "queued" && time.Since(backend.lastPoll) > fakeSilenceLimit {
			backend.state = "expired"
		}
		backend.lastPoll = time.Now()
		respond(writer, http.StatusOK, backend.advance())
	case "DELETE /api/speed-tests/" + fakeTestId:
		backend.state = "cancelled"
		backend.deleted <- struct{}{}
		writer.WriteHeader(http.StatusNoContent)
	default:
		respond(writer, http.StatusNotFound, map[string]any{"statusCode": 404})
	}
}

func (backend *fakeBackend) advance() map[string]any {
	body := map[string]any{
		"id": fakeTestId, "direction": backend.direction, "position": nil, "estimatedWaitSeconds": nil,
		"pollAfterSeconds": 0.05, "run": nil, "result": nil,
	}

	if backend.state == "queued" {
		if left := backend.queue[backend.direction] - backend.waited; left > 0 {
			backend.waited++
			body["position"] = left
			body["estimatedWaitSeconds"] = left * 28
		} else {
			backend.state = "ready"
		}
	}

	switch backend.state {
	case "ready":
		stages := backend.stages
		if offered := backend.offeredStages[backend.direction]; offered != nil {
			stages = offered
		}
		body["run"] = map[string]any{
			"token": "token-" + backend.direction, "url": backend.serviceUrl, "expiresAt": time.Now().Add(10 * time.Second),
			"maxBitsPerSecond": backend.maxBitsPerSecond, "stages": stages,
		}
	case "finished":
		body["result"] = backend.result()
	}
	body["state"] = backend.state
	return body
}

func (backend *fakeBackend) result() map[string]any {
	return map[string]any{
		"id": fakeTestId, "createdAt": "2026-12-22T12:00:00.000Z", "trigger": "manual", "siteCode": "htz-fsn1", "connections": 16,
		"upload": backend.results["upload"], "download": backend.results["download"], "addedLater": "kept",
	}
}

func (backend *fakeBackend) serveRun(writer http.ResponseWriter, request *http.Request) {
	if backend.interceptRun != nil && backend.interceptRun(writer, request) {
		return
	}

	backend.mu.Lock()
	direction := backend.direction
	run := backend.run(direction)
	credential := "token-" + direction
	if request.URL.Path == "/v1/ping" {
		credential = "ping-" + direction
	}
	if request.Header.Get("Authorization") != "Bearer "+credential {
		backend.mu.Unlock()
		respond(writer, http.StatusUnauthorized, nil)
		return
	}
	if request.URL.Path == "/v1/start" {
		defer backend.mu.Unlock()
		if backend.state != "ready" && !run.started {
			respond(writer, http.StatusConflict, nil)
			return
		}
		run.started = true
		backend.state = "running"
		respond(writer, http.StatusOK, map[string]any{"leaseMs": 34000, "pingKey": "ping-" + direction})
		return
	}
	if !run.started || run.ended {
		backend.mu.Unlock()
		respond(writer, http.StatusConflict, nil)
		return
	}
	run.protocols[request.Proto] = true
	backend.mu.Unlock()

	switch request.Method + " " + request.URL.Path {
	case "GET /v1/ping":
		time.Sleep(backend.pingDelay(run))
		writer.WriteHeader(http.StatusNoContent)
	case "POST /v1/upload":
		backend.serveUpload(writer, request, run)
	case "GET /v1/download":
		backend.serveDownload(writer, request, run)
	case "POST /v1/finish":
		backend.serveFinish(writer, request, run, direction)
	default:
		respond(writer, http.StatusNotFound, nil)
	}
}

func (backend *fakeBackend) pingDelay(run *fakeRun) time.Duration {
	backend.mu.Lock()
	defer backend.mu.Unlock()
	if run.parallel > 0 && backend.loadedPingDelay > 0 {
		return backend.loadedPingDelay
	}

	return 2 * time.Millisecond
}

func (backend *fakeBackend) enter(run *fakeRun, request *http.Request) func() {
	backend.mu.Lock()
	defer backend.mu.Unlock()
	run.parallel++
	run.maxParallel = max(run.maxParallel, run.parallel)
	run.peers[request.RemoteAddr] = true
	return func() {
		backend.mu.Lock()
		defer backend.mu.Unlock()
		run.parallel--
	}
}

func (backend *fakeBackend) pace(started time.Time, moved int) {
	due := time.Duration(0)
	if backend.connectionBytesPerSecond > 0 {
		due = time.Until(started.Add(time.Duration(moved) * time.Second / time.Duration(backend.connectionBytesPerSecond)))
	}
	time.Sleep(due)
}

func (backend *fakeBackend) paceTotal(moved int) {
	if backend.totalBytesPerSecond == 0 {
		return
	}

	backend.mu.Lock()
	if now := time.Now(); backend.nextServed.Before(now) {
		backend.nextServed = now
	}
	backend.nextServed = backend.nextServed.Add(time.Duration(moved) * time.Second / time.Duration(backend.totalBytesPerSecond))
	due := backend.nextServed
	backend.mu.Unlock()
	time.Sleep(time.Until(due))
}

func (backend *fakeBackend) serveUpload(writer http.ResponseWriter, request *http.Request, run *fakeRun) {
	defer backend.enter(run, request)()
	if request.ContentLength != fakePieceBytes {
		backend.t.Errorf("expected a content length of %d, got %d", fakePieceBytes, request.ContentLength)
	}

	started := time.Now()
	buffer := make([]byte, 16<<10)
	moved := 0
	for {
		count, err := request.Body.Read(buffer)
		moved += count
		backend.count(run, count)
		if err == io.EOF {
			break
		}
		if err != nil || backend.hasEnded(run) {
			return
		}
		backend.pace(started, moved)
		backend.paceTotal(count)
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (backend *fakeBackend) hasEnded(run *fakeRun) bool {
	backend.mu.Lock()
	defer backend.mu.Unlock()
	return run.ended
}

func (backend *fakeBackend) count(run *fakeRun, bytes int) {
	backend.mu.Lock()
	defer backend.mu.Unlock()
	if run.firstByte.IsZero() {
		run.firstByte = time.Now()
	}
	run.bytes += int64(bytes)
	bucket := int(time.Since(run.firstByte) / fakeBucket)
	for len(run.buckets) <= bucket {
		run.buckets = append(run.buckets, 0)
	}
	run.buckets[bucket] += int64(bytes)
}

func (backend *fakeBackend) serveDownload(writer http.ResponseWriter, request *http.Request, run *fakeRun) {
	defer backend.enter(run, request)()
	size, err := strconv.Atoi(request.URL.Query().Get("bytes"))
	if err != nil || size != fakePieceBytes {
		respond(writer, http.StatusBadRequest, nil)
		return
	}

	writer.Header().Set("Content-Length", strconv.Itoa(size))
	started := time.Now()
	chunk := make([]byte, 16<<10)
	for moved := 0; moved < size; moved += len(chunk) {
		// Counted first: the client can report a chunk before this handler runs again.
		backend.mu.Lock()
		run.bytes += int64(len(chunk))
		backend.mu.Unlock()
		if _, err := writer.Write(chunk); err != nil {
			return
		}
		backend.pace(started, moved+len(chunk))
		backend.paceTotal(len(chunk))
	}
}

func (backend *fakeBackend) serveFinish(writer http.ResponseWriter, request *http.Request, run *fakeRun, direction string) {
	var body struct {
		RttMs             *float64 `json:"rttMs"`
		JitterMs          *float64 `json:"jitterMs"`
		LoadedRttMs       *float64 `json:"loadedRttMs"`
		ReceivedBytes     []int64  `json:"receivedBytes"`
		OpenedConnections []int    `json:"openedConnections"`
	}
	_ = json.NewDecoder(request.Body).Decode(&body)

	backend.mu.Lock()
	defer backend.mu.Unlock()
	run.received, run.opened = body.ReceivedBytes, body.OpenedConnections
	buckets := run.buckets
	if direction == "download" {
		buckets = body.ReceivedBytes
		if sum(buckets) > run.bytes {
			respond(writer, http.StatusBadRequest, nil)
			return
		}
	}

	measurement := backend.measure(buckets, run.maxParallel)
	measurement.RttMs, measurement.JitterMs, measurement.LoadedRttMs = body.RttMs, body.JitterMs, body.LoadedRttMs
	backend.results[direction] = measurement
	run.ended = true
	backend.waited = 0
	backend.lastPoll = time.Now()
	if direction == "upload" {
		backend.direction, backend.state = "download", "queued"
	} else {
		backend.state = "finished"
	}
	respond(writer, http.StatusOK, map[string]any{"maxBitsPerSecond": backend.maxBitsPerSecond, "stages": measurement.Stages})
}

func (backend *fakeBackend) measure(buckets []int64, opened int) fakeMeasurement {
	measurement := fakeMeasurement{MaxBitsPerSecond: backend.maxBitsPerSecond, Stages: []fakeStageResult{}}
	end := int64(0)
	for _, stage := range backend.stages {
		first := (end + stage.WarmupMs) / fakeBucket.Milliseconds()
		end += stage.DurationMs
		last := end / fakeBucket.Milliseconds()
		if int64(len(buckets)) < last {
			break
		}
		speed := sum(buckets[first:last]) * 8 * 10 / (last - first)
		measurement.Stages = append(measurement.Stages, fakeStageResult{
			Connections: stage.Connections, OpenedConnections: min(opened, stage.Connections), BitsPerSecond: speed,
			Capped: float64(speed) >= 0.95*float64(backend.maxBitsPerSecond), Samples: []int64{speed},
		})
	}
	return measurement
}

func sum(values []int64) int64 {
	total := int64(0)
	for _, value := range values {
		total += value
	}
	return total
}

type stallingProxy struct {
	listener net.Listener
	mu       sync.Mutex
	stalled  bool
	resumed  *sync.Cond
}

func newStallingProxy(t *testing.T, target string) *stallingProxy {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	proxy := &stallingProxy{listener: listener}
	proxy.resumed = sync.NewCond(&proxy.mu)
	t.Cleanup(func() {
		listener.Close()
		proxy.setStalled(false)
	})

	go func() {
		for {
			client, err := listener.Accept()
			if err != nil {
				return
			}
			server, err := net.Dial("tcp", strings.TrimPrefix(target, "http://"))
			if err != nil {
				_ = client.Close()
				continue
			}
			go proxy.copy(server, client)
			go proxy.copy(client, server)
		}
	}()
	return proxy
}

func (proxy *stallingProxy) url() string {
	return fmt.Sprintf("http://%s", proxy.listener.Addr())
}

func (proxy *stallingProxy) setStalled(stalled bool) {
	proxy.mu.Lock()
	proxy.stalled = stalled
	proxy.mu.Unlock()
	proxy.resumed.Broadcast()
}

func (proxy *stallingProxy) copy(to, from net.Conn) {
	defer func() { _ = errors.Join(to.Close(), from.Close()) }()
	buffer := make([]byte, 32<<10)
	for {
		count, err := from.Read(buffer)
		proxy.mu.Lock()
		for proxy.stalled {
			proxy.resumed.Wait()
		}
		proxy.mu.Unlock()
		if count > 0 {
			if _, err := to.Write(buffer[:count]); err != nil {
				return
			}
		}
		if err != nil {
			return
		}
	}
}

func isPath(request *http.Request, paths ...string) bool {
	return slices.Contains(paths, request.URL.Path)
}

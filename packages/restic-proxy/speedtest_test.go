package main

import (
	"bufio"
	"context"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

const runMainVariable = "RESTIC_PROXY_TEST_RUN_MAIN"

func TestMain(m *testing.M) {
	if os.Getenv(runMainVariable) != "" {
		main()
		return
	}

	os.Exit(m.Run())
}

type event struct {
	Type                 string          `json:"type"`
	Version              int             `json:"version"`
	Direction            string          `json:"direction"`
	Position             int             `json:"position"`
	EstimatedWaitSeconds int             `json:"estimatedWaitSeconds"`
	Connections          int             `json:"connections"`
	OpenedConnections    int             `json:"openedConnections"`
	BitsPerSecond        int64           `json:"bitsPerSecond"`
	MaxBitsPerSecond     int64           `json:"maxBitsPerSecond"`
	Capped               bool            `json:"capped"`
	ElapsedMs            int64           `json:"elapsedMs"`
	TotalMs              int64           `json:"totalMs"`
	Result               json.RawMessage `json:"result"`
	Reason               string          `json:"reason"`
	Message              string          `json:"message"`
	RetryAfterSeconds    *int            `json:"retryAfterSeconds"`
}

type process struct {
	t       *testing.T
	command *exec.Cmd
	stdin   io.WriteCloser
	stdout  io.ReadCloser
	stderr  strings.Builder

	mu     sync.Mutex
	events []event
	seen   chan event
	read   chan struct{}
}

func newProcess(t *testing.T, environment map[string]string, args ...string) *process {
	t.Helper()
	p := &process{t: t, command: exec.Command(os.Args[0], args...), seen: make(chan event, 1000), read: make(chan struct{})}
	p.command.Env = append(os.Environ(), runMainVariable+"=1", "GORACE=halt_on_error=1")
	for name, value := range environment {
		p.command.Env = append(p.command.Env, name+"="+value)
	}
	p.command.Stderr = &p.stderr
	t.Cleanup(func() {
		if p.command.Process != nil {
			_ = p.command.Process.Kill()
		}
	})
	return p
}

func startProcess(t *testing.T, environment map[string]string, args ...string) *process {
	t.Helper()
	p := newProcess(t, environment, args...)

	var err error
	if p.stdin, err = p.command.StdinPipe(); err != nil {
		t.Fatal(err)
	}
	if p.stdout, err = p.command.StdoutPipe(); err != nil {
		t.Fatal(err)
	}
	if err := p.command.Start(); err != nil {
		t.Fatal(err)
	}

	go p.readEvents()
	return p
}

func (p *process) readEvents() {
	defer close(p.read)
	lines := bufio.NewScanner(p.stdout)
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		var parsed event
		if err := json.Unmarshal(lines.Bytes(), &parsed); err != nil {
			p.t.Errorf("stdout has a line that is not JSON: %s", lines.Text())
			continue
		}
		p.mu.Lock()
		p.events = append(p.events, parsed)
		p.mu.Unlock()
		p.seen <- parsed
	}
}

func (p *process) waitFor(matches func(event) bool) event {
	p.t.Helper()
	timeout := time.After(20 * time.Second)
	for {
		select {
		case next := <-p.seen:
			if matches(next) {
				return next
			}
		case <-timeout:
			p.t.Fatalf("the expected line never came, got %+v\n%s", p.all(), p.stderr.String())
		}
	}
}

func (p *process) all() []event {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Clone(p.events)
}

func (p *process) wait() int {
	p.t.Helper()
	timer := time.AfterFunc(40*time.Second, func() { _ = p.command.Process.Kill() })
	defer timer.Stop()
	<-p.read
	_ = p.command.Wait()
	return p.command.ProcessState.ExitCode()
}

func (p *process) expectExit(expected int) []event {
	p.t.Helper()
	if code := p.wait(); code != expected {
		p.t.Fatalf("expected exit code %d, got %d\n%+v\n%s", expected, code, p.all(), p.stderr.String())
	}
	return p.all()
}

func (p *process) expectFailure(reason string) event {
	p.t.Helper()
	events := p.expectExit(1)
	last := events[len(events)-1]
	if last.Type != "error" || last.Reason != reason || last.Message == "" {
		p.t.Fatalf("expected an error with reason %s, got %+v\n%s", reason, last, p.stderr.String())
	}
	return last
}

func speedTestEnvironment(apiUrl string) map[string]string {
	return map[string]string{
		"RESTIC_PROXY_API_URL":               apiUrl + "/api",
		"RESTIC_PROXY_DEFAULT_SESSION_TOKEN": fakeSessionToken,
		"RESTIC_PROXY_HEADERS":               "x-host-app:immich,x-host-version:2.4.0",
	}
}

func startSpeedTest(backend *fakeBackend, args ...string) *process {
	backend.t.Helper()
	return startProcess(backend.t, speedTestEnvironment(backend.api.URL), append([]string{"speed-test", "--connections", "16"}, args...)...)
}

func ofType(events []event, eventType, direction string) []event {
	return slices.DeleteFunc(slices.Clone(events), func(e event) bool { return e.Type != eventType || e.Direction != direction })
}

func expectSpeed(t *testing.T, name string, actual int64, expected, tolerance float64) {
	t.Helper()
	if math.Abs(float64(actual)-expected) > expected*tolerance {
		t.Errorf("%s: expected about %.0f bit/s, got %d", name, expected, actual)
	}
}

func (backend *fakeBackend) expectDelete() {
	backend.t.Helper()
	select {
	case <-backend.deleted:
	case <-time.After(time.Second):
		backend.t.Error("expected the test to be deleted on the server")
	}
}

func TestSpeedTest_UploadsThenDownloads(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t)
	backend.queue = map[string]int{"upload": 3, "download": 2}
	backend.loadedPingDelay = 120 * time.Millisecond
	backend.start()

	events := startSpeedTest(backend).expectExit(0)

	if events[0].Type != "started" || events[0].Version != 1 {
		t.Errorf("expected the first line to be started, got %+v", events[0])
	}
	if last := events[len(events)-1]; last.Type != "result" {
		t.Errorf("expected the last line to be the result, got %+v", last)
	} else if !strings.Contains(string(last.Result), `"addedLater":"kept"`) {
		t.Errorf("expected the result exactly as the server sent it, got %s", last.Result)
	}

	directions := []string{}
	for _, e := range events {
		if e.Direction != "" && (len(directions) == 0 || directions[len(directions)-1] != e.Direction) {
			directions = append(directions, e.Direction)
		}
	}
	if !slices.Equal(directions, []string{"upload", "download"}) {
		t.Errorf("expected all upload lines before the download ones, got %v", directions)
	}

	for direction, places := range backend.queue {
		waiting := ofType(events, "waiting", direction)
		if len(waiting) != places {
			t.Fatalf("expected %d waiting lines for the %s, got %d", places, direction, len(waiting))
		}
		for i, line := range waiting {
			if line.Position != places-i || line.EstimatedWaitSeconds != 28*(places-i) {
				t.Errorf("unexpected place in the %s queue: %+v", direction, line)
			}
		}

		running := ofType(events, "running", direction)
		if len(running) < 2 || running[0].ElapsedMs != 500 || running[0].TotalMs != 1600 || running[0].Connections != 2 {
			t.Fatalf("unexpected running lines for the %s: %+v", direction, running)
		}
		if running[1].Connections != 4 || running[1].BitsPerSecond <= 0 {
			t.Errorf("expected live speed with 4 connections, got %+v", running[1])
		}

		stages := ofType(events, "stage", direction)
		if len(stages) != 2 {
			t.Fatalf("expected 2 stages for the %s, got %+v", direction, stages)
		}
		for i, connections := range []int{2, 4} {
			if stages[i].Connections != connections || stages[i].MaxBitsPerSecond != backend.maxBitsPerSecond || stages[i].Capped {
				t.Errorf("unexpected %s stage: %+v", direction, stages[i])
			}
			expectSpeed(t, direction, stages[i].BitsPerSecond, float64(connections*backend.connectionBytesPerSecond*8), 0.25)
		}

		run := backend.runs[direction]
		if len(run.peers) != 4 || run.maxParallel != 4 {
			t.Errorf("expected 4 connections carrying 4 requests, got %d carrying %d", len(run.peers), run.maxParallel)
		}
		if result := backend.results[direction]; result.RttMs == nil || *result.RttMs < 2 || *result.RttMs > 100 {
			t.Errorf("expected a round trip time for the %s, got %v", direction, result.RttMs)
		}
		if result := backend.results[direction]; result.JitterMs == nil || *result.JitterMs > 100 {
			t.Errorf("expected jitter for the %s, got %v", direction, result.JitterMs)
		}
		if result := backend.results[direction]; result.LoadedRttMs == nil || *result.LoadedRttMs < 120 || *result.LoadedRttMs > 300 {
			t.Errorf("expected the latency while the %s ran, got %v", direction, result.LoadedRttMs)
		}
	}

	if upload := backend.runs["upload"]; upload.received != nil || upload.opened != nil {
		t.Error("expected received bytes and open connections only for the download")
	}
	if opened := backend.runs["download"].opened; !slices.Equal(opened, []int{2, 4}) {
		t.Errorf("expected 2 and then 4 downloads at once, got %v", opened)
	}
	if backend.created["trigger"] != "manual" || backend.created["connections"] != 16.0 {
		t.Errorf("unexpected request: %+v", backend.created)
	}
	for name, expected := range map[string]string{"x-host-app": "immich", "x-host-version": "2.4.0", "x-host-os": runtime.GOOS} {
		if actual := backend.headers.Get(name); actual != expected {
			t.Errorf("expected header %s to be %q, got %q", name, expected, actual)
		}
	}
}

func TestSpeedTest_ReusesConnectionsBetweenPieces(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t)
	backend.connectionBytesPerSecond = 0
	backend.maxBitsPerSecond = 1_000_000_000_000
	backend.start()

	startSpeedTest(backend).expectExit(0)

	for _, direction := range []string{"upload", "download"} {
		run := backend.runs[direction]
		if pieces := run.bytes / fakePieceBytes; pieces < 5 {
			t.Fatalf("expected several pieces in the %s, got %d", direction, pieces)
		}
		if len(run.peers) != 4 {
			t.Errorf("expected the %s to stay on 4 connections, got %d", direction, len(run.peers))
		}
	}
}

func TestSpeedTest_StaysOnHttp1OverTls(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t).startTLS()
	certificate := filepath.Join(t.TempDir(), "ca.pem")
	encoded := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: backend.service.Certificate().Raw})
	if err := os.WriteFile(certificate, encoded, 0o600); err != nil {
		t.Fatal(err)
	}
	environment := speedTestEnvironment(backend.api.URL)
	environment["SSL_CERT_FILE"] = certificate

	startProcess(t, environment, "speed-test", "--connections", "4").expectExit(0)

	for direction, run := range backend.runs {
		if len(run.protocols) != 1 || !run.protocols["HTTP/1.1"] {
			t.Errorf("expected only HTTP/1.1 in the %s, got %v", direction, run.protocols)
		}
		if len(run.peers) != 4 {
			t.Errorf("expected 4 connections in the %s, got %d", direction, len(run.peers))
		}
	}
}

func TestSpeedTest_FindsTheApiThroughTheWellKnownDocument(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t).start()
	discovery := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path == "/well-known" {
			respond(writer, http.StatusOK, map[string]string{"meta_url": "http://" + request.Host + "/meta"})
			return
		}
		respond(writer, http.StatusOK, map[string]string{"api_root": backend.api.URL + "/api"})
	}))
	t.Cleanup(discovery.Close)
	environment := speedTestEnvironment("")
	delete(environment, "RESTIC_PROXY_API_URL")
	environment["RESTIC_PROXY_WELL_KNOWN"] = discovery.URL + "/well-known"

	startProcess(t, environment, "speed-test", "--connections", "4", "--automatic").expectExit(0)

	if backend.created["trigger"] != "automatic" {
		t.Errorf("expected an automatic test, got %+v", backend.created)
	}
}

func TestSpeedTest_Refusals(t *testing.T) {
	t.Parallel()
	refusal := func(reason string, retryAfter any) map[string]any {
		return map[string]any{"statusCode": 429, "message": "refused", "reason": reason, "retryAfterSeconds": retryAfter}
	}
	cases := []struct {
		name       string
		status     int
		body       any
		reason     string
		retryAfter int
	}{
		{name: "already queued", status: 429, body: refusal("already_queued", 5), reason: "already_queued", retryAfter: 5},
		{name: "cooldown", status: 429, body: refusal("cooldown", 60), reason: "cooldown", retryAfter: 60},
		{name: "queue full", status: 429, body: refusal("queue_full", nil), reason: "queue_full"},
		{name: "not needed", status: 429, body: refusal("not_needed", nil), reason: "not_needed"},
		{name: "rate limited by something else", status: 429, body: "slow down", reason: "unavailable"},
		{name: "switched off", status: 503, body: map[string]any{"statusCode": 503}, reason: "unavailable"},
		{name: "signed out", status: 401, body: map[string]any{"statusCode": 401}, reason: "not_allowed"},
		{name: "flag off", status: 403, body: map[string]any{"statusCode": 403}, reason: "not_allowed"},
		{name: "server without speed tests", status: 404, body: map[string]any{"statusCode": 404}, reason: "unavailable"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			backend := newFakeBackend(t)
			backend.interceptApi = func(writer http.ResponseWriter, _ *http.Request) bool {
				respond(writer, tc.status, tc.body)
				return true
			}

			failure := startSpeedTest(backend.start()).expectFailure(tc.reason)

			if tc.retryAfter == 0 && failure.RetryAfterSeconds != nil {
				t.Errorf("expected no retry time, got %d", *failure.RetryAfterSeconds)
			}
			if tc.retryAfter != 0 && (failure.RetryAfterSeconds == nil || *failure.RetryAfterSeconds != tc.retryAfter) {
				t.Errorf("expected to retry after %d s, got %v", tc.retryAfter, failure.RetryAfterSeconds)
			}
		})
	}
}

func TestSpeedTest_ServerUnreachable(t *testing.T) {
	t.Parallel()
	events := startProcess(t, speedTestEnvironment("http://127.0.0.1:1"), "speed-test", "--connections", "4")
	events.expectFailure("network")
}

func TestSpeedTest_NoSessionToken(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t).start()
	environment := speedTestEnvironment(backend.api.URL)
	environment["RESTIC_PROXY_DEFAULT_SESSION_TOKEN"] = ""

	startProcess(t, environment, "speed-test", "--connections", "4").expectFailure("not_allowed")
}

func TestSpeedTest_InvalidConfiguration(t *testing.T) {
	t.Parallel()
	events := startProcess(t, map[string]string{"LOG_LEVEL": "loud"}, "speed-test", "--connections", "4")
	events.expectFailure("unavailable")
	if first := events.all()[0]; first.Type != "started" {
		t.Errorf("expected started first, got %+v", first)
	}
}

func TestSpeedTest_StopsAfterACappedStage(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t)
	backend.stages = []fakeStage{{Connections: 2, DurationMs: 3000, WarmupMs: 1000}, {Connections: 4, DurationMs: 3000, WarmupMs: 1000}}
	backend.connectionBytesPerSecond = 0
	backend.totalBytesPerSecond = 6_250_000
	backend.maxBitsPerSecond = 10_000_000
	backend.start()

	events := startSpeedTest(backend).expectExit(0)

	for _, direction := range []string{"upload", "download"} {
		stages := ofType(events, "stage", direction)
		if len(stages) != 1 || !stages[0].Capped || stages[0].Connections != 2 || stages[0].MaxBitsPerSecond != backend.maxBitsPerSecond {
			t.Errorf("expected the %s to stop after one capped stage, got %+v", direction, stages)
		}
		if opened := len(backend.runs[direction].peers); opened != 2 {
			t.Errorf("expected no more than 2 connections in the %s, got %d", direction, opened)
		}
	}
}

func TestSpeedTest_SlowLineWithOnePieceOutlastingTheTest(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t)
	backend.stages = []fakeStage{{Connections: 2, DurationMs: 3000, WarmupMs: 1000}, {Connections: 4, DurationMs: 3000, WarmupMs: 1000}}
	backend.connectionBytesPerSecond = 0
	backend.totalBytesPerSecond = 300_000
	backend.start()

	events := startSpeedTest(backend).expectExit(0)

	for _, direction := range []string{"upload", "download"} {
		stages := ofType(events, "stage", direction)
		if len(stages) != 2 {
			t.Fatalf("expected both %s stages, got %+v", direction, stages)
		}
		for _, stage := range stages {
			expectSpeed(t, direction, stage.BitsPerSecond, 2_400_000, 0.25)
		}
		total, readings := int64(0), ofType(events, "running", direction)
		for _, running := range readings {
			total += running.BitsPerSecond
		}
		if average := total / int64(len(readings)); average > 3*2_400_000 {
			t.Errorf("expected the live %s speed to leave out what only reached the socket buffers, got %d on average", direction, average)
		}
		if bytes := backend.runs[direction].bytes; bytes >= fakePieceBytes {
			t.Errorf("expected less than one piece in the %s, got %d bytes", direction, bytes)
		}
	}
}

func TestSpeedTest_IgnoresTheUploadLimit(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t).start()
	environment := speedTestEnvironment(backend.api.URL)
	environment["RESTIC_PROXY_THROTTLE_BYTES_PER_SEC"] = "100000"

	events := startProcess(t, environment, "speed-test", "--connections", "4").expectExit(0)

	expectSpeed(t, "upload", ofType(events, "stage", "upload")[1].BitsPerSecond, 64_000_000, 0.25)
}

func TestSpeedTest_KeepsItsPlaceThroughBadPolls(t *testing.T) {
	t.Parallel()
	cases := map[string]func(http.ResponseWriter, *http.Request){
		"errors": func(writer http.ResponseWriter, _ *http.Request) { respond(writer, http.StatusBadGateway, nil) },
		"silence": func(_ http.ResponseWriter, request *http.Request) {
			<-request.Context().Done()
		},
	}

	for name, answer := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			backend := newFakeBackend(t)
			backend.queue = map[string]int{"upload": 3}
			var polls atomic.Int32
			backend.interceptApi = func(writer http.ResponseWriter, request *http.Request) bool {
				if request.Method != http.MethodGet || polls.Add(1) > 3 {
					return false
				}
				answer(writer, request)
				return true
			}

			events := startSpeedTest(backend.start()).expectExit(0)

			if waiting := ofType(events, "waiting", "upload"); len(waiting) != 3 || waiting[2].Position != 1 {
				t.Errorf("expected the test to keep moving up the queue, got %+v", waiting)
			}
		})
	}
}

func TestSpeedTest_LosesTheServerWhileWaiting(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t)
	backend.queue = map[string]int{"upload": 1000}
	backend.start()
	p := startSpeedTest(backend)
	p.waitFor(func(e event) bool { return e.Type == "waiting" })
	backend.api.CloseClientConnections()
	backend.api.Listener.Close()

	began := time.Now()
	p.expectFailure("network")
	if elapsed := time.Since(began); elapsed > 15*time.Second {
		t.Errorf("expected to give up sooner than after %s", elapsed)
	}
}

func TestSpeedTest_PlaceInTheQueueExpires(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t)
	backend.queue = map[string]int{"upload": 1000}
	backend.start()
	p := startSpeedTest(backend)
	p.waitFor(func(e event) bool { return e.Type == "waiting" })
	backend.mu.Lock()
	backend.state = "expired"
	backend.mu.Unlock()

	p.expectFailure("expired")
}

func TestSpeedTest_SessionEndsDuringTheRun(t *testing.T) {
	t.Parallel()
	for name, intercept := range map[string]func(*fakeBackend){
		"poll after the upload": func(backend *fakeBackend) {
			backend.interceptApi = func(writer http.ResponseWriter, request *http.Request) bool {
				backend.mu.Lock()
				defer backend.mu.Unlock()
				if request.Method != http.MethodGet || backend.direction != "download" {
					return false
				}
				respond(writer, http.StatusUnauthorized, nil)
				return true
			}
		},
		"speed test service": func(backend *fakeBackend) {
			var pieces atomic.Int32
			backend.interceptRun = func(writer http.ResponseWriter, request *http.Request) bool {
				if !isPath(request, "/v1/download") || pieces.Add(1) < 3 {
					return false
				}
				respond(writer, http.StatusUnauthorized, nil)
				return true
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			backend := newFakeBackend(t)
			intercept(backend)

			p := startSpeedTest(backend.start())
			p.expectFailure("not_allowed")

			if stages := ofType(p.all(), "stage", "upload"); len(stages) != 2 {
				t.Errorf("expected the finished upload to be reported, got %+v", stages)
			}
		})
	}
}

func TestSpeedTest_ServerEndsTheTestEarly(t *testing.T) {
	t.Parallel()
	for _, direction := range []string{"upload", "download"} {
		t.Run(direction, func(t *testing.T) {
			t.Parallel()
			backend := newFakeBackend(t)
			backend.stages = []fakeStage{{Connections: 4, DurationMs: 2000, WarmupMs: 1000}}
			p := startSpeedTest(backend.start())
			p.waitFor(func(e event) bool { return e.Type == "running" && e.Direction == direction })
			backend.mu.Lock()
			backend.run(direction).ended = true
			backend.mu.Unlock()
			backend.service.CloseClientConnections()

			began := time.Now()
			p.expectFailure("expired")
			if elapsed := time.Since(began); elapsed > 5*time.Second {
				t.Errorf("expected to notice sooner than after %s", elapsed)
			}
		})
	}
}

func TestSpeedTest_StartRefused(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t)
	backend.interceptRun = func(writer http.ResponseWriter, _ *http.Request) bool {
		respond(writer, http.StatusConflict, nil)
		return true
	}

	startSpeedTest(backend.start()).expectFailure("expired")
	backend.expectDelete()
}

func TestSpeedTest_LosesTheNetworkMidTest(t *testing.T) {
	t.Parallel()
	for _, direction := range []string{"upload", "download"} {
		t.Run(direction, func(t *testing.T) {
			t.Parallel()
			backend := newFakeBackend(t)
			backend.stages = []fakeStage{{Connections: 4, DurationMs: 1000, WarmupMs: 200}, {Connections: 8, DurationMs: 20_000, WarmupMs: 1000}}
			if direction == "download" {
				backend.stages[1] = fakeStage{Connections: 8, DurationMs: 1000, WarmupMs: 200}
			}
			backend.start()
			proxy := newStallingProxy(t, backend.service.URL)
			backend.mu.Lock()
			backend.serviceUrl = proxy.url()
			backend.mu.Unlock()

			p := startSpeedTest(backend)
			p.waitFor(func(e event) bool {
				if e.Type == "waiting" || e.Direction != direction {
					return false
				}
				return e.Type == "running"
			})
			proxy.setStalled(true)

			began := time.Now()
			failure := p.expectFailure("network")
			if elapsed := time.Since(began); elapsed > 20*time.Second {
				t.Errorf("expected to give up sooner than after %s", elapsed)
			}
			if failure.Message == "" {
				t.Error("expected a message")
			}
			backend.expectDelete()
		})
	}
}

func TestSpeedTest_FinishAnswerIsLost(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t)
	backend.interceptRun = func(_ http.ResponseWriter, request *http.Request) bool {
		if !isPath(request, "/v1/finish") {
			return false
		}
		backend.mu.Lock()
		direction := backend.direction
		run := backend.run(direction)
		backend.mu.Unlock()
		backend.serveFinish(httptest.NewRecorder(), request, run, direction)
		panic(http.ErrAbortHandler)
	}

	events := startSpeedTest(backend.start()).expectExit(0)

	for _, direction := range []string{"upload", "download"} {
		if stages := ofType(events, "stage", direction); len(stages) != 2 {
			t.Errorf("expected the %s stages from the saved result, got %+v", direction, stages)
		}
	}
}

func TestSpeedTest_FinishAnswerIsHeldUp(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t)
	backend.queue["download"] = 3
	backend.interceptRun = func(_ http.ResponseWriter, request *http.Request) bool {
		if !isPath(request, "/v1/finish") {
			return false
		}
		backend.mu.Lock()
		direction := backend.direction
		run := backend.run(direction)
		backend.mu.Unlock()
		backend.serveFinish(httptest.NewRecorder(), request, run, direction)
		<-request.Context().Done()
		return true
	}

	began := time.Now()
	events := startSpeedTest(backend.start()).expectExit(0)

	if elapsed := time.Since(began); elapsed > 15*time.Second {
		t.Errorf("expected polls to show that the measurements were saved, took %s", elapsed)
	}
	for _, direction := range []string{"upload", "download"} {
		if stages := ofType(events, "stage", direction); len(stages) != 2 {
			t.Errorf("expected the %s stages from the saved result, got %+v", direction, stages)
		}
	}
}

func TestSpeedTest_TransfersFailWhilePingsWork(t *testing.T) {
	t.Parallel()
	for _, outage := range []struct {
		name, reason string
		refuse       func(context.Context, http.ResponseWriter, *http.Request)
	}{
		{"errors", "unavailable", func(_ context.Context, writer http.ResponseWriter, _ *http.Request) {
			respond(writer, http.StatusServiceUnavailable, nil)
		}},
		{"silence", "network", func(untilTestEnds context.Context, _ http.ResponseWriter, request *http.Request) {
			_, _ = io.CopyN(io.Discard, request.Body, 64<<10)
			<-untilTestEnds.Done()
		}},
	} {
		for _, path := range []string{"/v1/upload", "/v1/download"} {
			t.Run(outage.name+path, func(t *testing.T) {
				t.Parallel()
				backend := newFakeBackend(t)
				backend.connectionBytesPerSecond = 40_000_000
				backend.offeredStages[strings.TrimPrefix(path, "/v1/")] = []fakeStage{{Connections: 4, DurationMs: 20_000, WarmupMs: 1000}}
				var pieces atomic.Int32
				backend.interceptRun = func(writer http.ResponseWriter, request *http.Request) bool {
					if !isPath(request, path) || pieces.Add(1) < 4 {
						return false
					}
					outage.refuse(t.Context(), writer, request)
					return true
				}

				startSpeedTest(backend.start()).expectFailure(outage.reason)
				backend.expectDelete()
			})
		}
	}
}

func TestSpeedTest_OneConnectionKeepsFailing(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t)
	backend.stages = []fakeStage{{Connections: 2, DurationMs: 6000, WarmupMs: 1000}}
	backend.connectionBytesPerSecond = 500_000
	var first sync.Map
	backend.interceptRun = func(writer http.ResponseWriter, request *http.Request) bool {
		if !isPath(request, "/v1/upload", "/v1/download") {
			return false
		}
		if _, isTaken := first.LoadOrStore(request.URL.Path, true); !isTaken {
			return false
		}
		respond(writer, http.StatusServiceUnavailable, nil)
		return true
	}

	startSpeedTest(backend.start()).expectExit(0)
}

func TestSpeedTest_StartsWithoutWaitingForTheNetwork(t *testing.T) {
	t.Parallel()
	contacted := make(chan struct{}, 10)
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, request *http.Request) {
		contacted <- struct{}{}
		_, _ = io.Copy(io.Discard, request.Body)
		<-request.Context().Done()
	}))
	t.Cleanup(server.Close)
	t.Cleanup(server.CloseClientConnections)

	p := startProcess(t, speedTestEnvironment(server.URL), "speed-test", "--connections", "4")
	p.waitFor(func(e event) bool { return e.Type == "started" })
	select {
	case <-contacted:
	case <-time.After(5 * time.Second):
		t.Fatal("expected a request to the API")
	}
}

type cancelPhase struct {
	name      string
	prepare   func(*fakeBackend) (reached <-chan struct{})
	lastSeen  func(event) bool
	hasNoTest bool
}

func hold(match func(*http.Request) bool, intercept *func(http.ResponseWriter, *http.Request) bool) <-chan struct{} {
	reached := make(chan struct{}, 100)
	*intercept = func(_ http.ResponseWriter, request *http.Request) bool {
		if !match(request) {
			return false
		}
		reached <- struct{}{}
		_, _ = io.Copy(io.Discard, request.Body)
		<-request.Context().Done()
		return true
	}
	return reached
}

func cancelPhases() []cancelPhase {
	running := func(direction string) func(event) bool {
		return func(e event) bool { return e.Type == "running" && e.Direction == direction }
	}
	return []cancelPhase{
		{name: "joining with a slow answer", prepare: func(backend *fakeBackend) <-chan struct{} {
			reached := make(chan struct{}, 1)
			backend.interceptApi = func(_ http.ResponseWriter, request *http.Request) bool {
				if request.Method == http.MethodPost {
					reached <- struct{}{}
					time.Sleep(700 * time.Millisecond)
				}
				return false
			}
			return reached
		}},
		{name: "joining with no answer", hasNoTest: true, prepare: func(backend *fakeBackend) <-chan struct{} {
			return hold(func(request *http.Request) bool { return request.Method == http.MethodPost }, &backend.interceptApi)
		}},
		{name: "waiting to upload", prepare: func(backend *fakeBackend) <-chan struct{} {
			backend.queue["upload"] = 1000
			return nil
		}, lastSeen: func(e event) bool { return e.Type == "waiting" }},
		{name: "poll with no answer", prepare: func(backend *fakeBackend) <-chan struct{} {
			backend.queue["upload"] = 1000
			return hold(func(request *http.Request) bool { return request.Method == http.MethodGet }, &backend.interceptApi)
		}},
		{name: "starting", prepare: func(backend *fakeBackend) <-chan struct{} {
			return hold(func(request *http.Request) bool { return isPath(request, "/v1/start") }, &backend.interceptRun)
		}},
		{name: "measuring the round trip", prepare: func(backend *fakeBackend) <-chan struct{} {
			return hold(func(request *http.Request) bool { return isPath(request, "/v1/ping") }, &backend.interceptRun)
		}},
		{name: "uploading", lastSeen: running("upload")},
		{name: "finishing", prepare: func(backend *fakeBackend) <-chan struct{} {
			return hold(func(request *http.Request) bool { return isPath(request, "/v1/finish") }, &backend.interceptRun)
		}},
		{name: "waiting to download", prepare: func(backend *fakeBackend) <-chan struct{} {
			backend.queue["download"] = 1000
			return nil
		}, lastSeen: func(e event) bool { return e.Type == "waiting" && e.Direction == "download" }},
		{name: "downloading", lastSeen: running("download")},
	}
}

func skipWithoutSignals(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("Windows cannot send an interrupt to another process")
	}
}

func TestSpeedTest_Cancelling(t *testing.T) {
	t.Parallel()
	triggers := map[string]func(*process) error{
		"closed stdin": func(p *process) error { return p.stdin.Close() },
	}
	if runtime.GOOS != "windows" {
		triggers["SIGINT"] = func(p *process) error { return p.command.Process.Signal(os.Interrupt) }
		triggers["SIGTERM"] = func(p *process) error { return p.command.Process.Signal(syscall.SIGTERM) }
	}

	for _, phase := range cancelPhases() {
		for name, trigger := range triggers {
			t.Run(phase.name+"/"+name, func(t *testing.T) {
				t.Parallel()
				backend := newFakeBackend(t)
				var reached <-chan struct{}
				if phase.prepare != nil {
					reached = phase.prepare(backend)
				}

				p := startSpeedTest(backend.start(), "--cancel-on-stdin-close")
				if phase.lastSeen != nil {
					p.waitFor(phase.lastSeen)
				}
				if reached != nil {
					select {
					case <-reached:
					case <-time.After(20 * time.Second):
						t.Fatalf("never got as far as %s", phase.name)
					}
				}

				began := time.Now()
				if err := trigger(p); err != nil {
					t.Fatal(err)
				}
				events := p.expectExit(130)
				if elapsed := time.Since(began); elapsed > 2*time.Second {
					t.Errorf("expected to exit within 2 s, took %s", elapsed)
				}
				if last := events[len(events)-1]; last.Type == "error" || last.Type == "result" {
					t.Errorf("expected no outcome after a cancel, got %+v", last)
				}
				if !phase.hasNoTest {
					backend.expectDelete()
				}
			})
		}
	}
}

func TestSpeedTest_CancellingBeforeTheApiIsFound(t *testing.T) {
	t.Parallel()
	skipWithoutSignals(t)
	contacted := make(chan struct{}, 10)
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, request *http.Request) {
		contacted <- struct{}{}
		_, _ = io.Copy(io.Discard, request.Body)
		<-request.Context().Done()
	}))
	t.Cleanup(server.Close)
	t.Cleanup(server.CloseClientConnections)
	environment := speedTestEnvironment("")
	environment["RESTIC_PROXY_API_URL"] = ""
	environment["RESTIC_PROXY_WELL_KNOWN"] = server.URL
	p := startProcess(t, environment, "speed-test", "--connections", "4")
	<-contacted

	began := time.Now()
	if err := p.command.Process.Signal(os.Interrupt); err != nil {
		t.Fatal(err)
	}
	p.expectExit(130)
	if elapsed := time.Since(began); elapsed > time.Second {
		t.Errorf("expected to exit at once, took %s", elapsed)
	}
}

func TestSpeedTest_StdinIsIgnoredWithoutTheFlag(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t).start()
	p := startSpeedTest(backend)
	if err := p.stdin.Close(); err != nil {
		t.Fatal(err)
	}

	p.expectExit(0)
}

func TestSpeedTest_CancelsWhenNobodyReadsTheOutput(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t)
	backend.queue["upload"] = 1000
	p := startSpeedTest(backend.start())
	p.waitFor(func(e event) bool { return e.Type == "waiting" })
	p.stdout.Close()

	p.expectExit(130)
	backend.expectDelete()
}

func TestSpeedTest_CancelsWhileTheOutputIsFull(t *testing.T) {
	t.Parallel()
	skipWithoutSignals(t)
	for name, isReached := range map[string]func(*fakeBackend) bool{
		"waiting":   func(backend *fakeBackend) bool { return backend.waited > 0 },
		"uploading": func(backend *fakeBackend) bool { return backend.run("upload").bytes > 0 },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			backend := newFakeBackend(t)
			backend.stages[1].DurationMs = 20_000
			if name == "waiting" {
				backend.queue["upload"] = 1000
			}
			backend.start()

			unread, output, err := os.Pipe()
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				_ = unread.Close()
				_ = output.Close()
			})
			p := newProcess(t, speedTestEnvironment(backend.api.URL), "speed-test", "--connections", "16")
			p.command.Stdout = output
			if err := p.command.Start(); err != nil {
				t.Fatal(err)
			}
			backend.waitUntil(isReached)
			go func() { _, _ = output.Write(make([]byte, 4<<20)) }()
			time.Sleep(time.Second)

			began := time.Now()
			if err := p.command.Process.Signal(os.Interrupt); err != nil {
				t.Fatal(err)
			}
			timer := time.AfterFunc(20*time.Second, func() { _ = p.command.Process.Kill() })
			defer timer.Stop()
			_ = p.command.Wait()
			if code := p.command.ProcessState.ExitCode(); code != 130 {
				t.Errorf("expected exit code 130, got %d\n%s", code, p.stderr.String())
			}
			if elapsed := time.Since(began); elapsed > 2*time.Second {
				t.Errorf("expected to exit within 2 s, took %s", elapsed)
			}
			backend.expectDelete()
		})
	}
}

func TestSpeedTest_IgnoresTheListeningAddress(t *testing.T) {
	t.Parallel()
	backend := newFakeBackend(t).start()
	environment := speedTestEnvironment(backend.api.URL)
	environment["RESTIC_PROXY_HOST"] = "0.0.0.0"

	startProcess(t, environment, "speed-test", "--connections", "4").expectExit(0)
}

func TestSpeedTest_UsageErrors(t *testing.T) {
	t.Parallel()
	for _, args := range [][]string{
		{"speed-test"},
		{"speed-test", "--connections", "0"},
		{"speed-test", "--connections", "many"},
		{"speed-test", "--connections", "4", "extra"},
		{"speed-test-image", "--theme", "sepia"},
	} {
		t.Run(strings.Join(args, " "), func(t *testing.T) {
			t.Parallel()
			p := startProcess(t, nil, args...)
			if events := p.expectExit(2); len(events) != 0 {
				t.Errorf("expected nothing on stdout, got %+v", events)
			}
			if p.stderr.Len() == 0 {
				t.Error("expected an explanation on stderr")
			}
		})
	}
}

func TestMain_OtherArgumentsStillStartTheProxy(t *testing.T) {
	t.Parallel()
	if runtime.GOOS == "windows" {
		t.Skip("a process cannot inherit the ready descriptor on Windows")
	}
	for _, args := range [][]string{nil, {"serve"}, {"--connections", "16"}} {
		t.Run(fmt.Sprint(args), func(t *testing.T) {
			t.Parallel()
			reader, writer, err := os.Pipe()
			if err != nil {
				t.Fatal(err)
			}
			defer reader.Close()
			command := exec.Command(os.Args[0], args...)
			command.Env = append(os.Environ(), runMainVariable+"=1", "RESTIC_PROXY_PORT=0", "RESTIC_PROXY_READY_FD=3", "RESTIC_PROXY_API_URL=http://127.0.0.1:1")
			command.ExtraFiles = []*os.File{writer}
			var stdout strings.Builder
			command.Stdout = &stdout
			if err := command.Start(); err != nil {
				t.Fatal(err)
			}
			writer.Close()

			var ready struct {
				Port int `json:"port"`
			}
			if err := json.NewDecoder(reader).Decode(&ready); err != nil || ready.Port == 0 {
				t.Errorf("expected the proxy to report its port, got %+v, %v", ready, err)
			}
			_ = command.Process.Kill()
			_ = command.Wait()
			if stdout.Len() != 0 {
				t.Errorf("expected nothing on stdout, got %q", stdout.String())
			}
		})
	}
}

func TestSpeedTestImage(t *testing.T) {
	t.Parallel()
	direction := `{"rttMs":23.4,"jitterMs":1.4,"loadedRttMs":85.2,"maxBitsPerSecond":10000000000,"stages":[{"connections":4,"openedConnections":4,"bitsPerSecond":412000000,"capped":false,"samples":[1]}]}`
	cases := []struct {
		name  string
		args  []string
		input string
		exit  int
	}{
		{name: "both directions", input: `{"id":"x","createdAt":"2026-12-22T12:00:00.000Z","hostApp":null,"upload":` + direction + `,"download":` + direction + `}`},
		{name: "light theme", args: []string{"--theme", "light"}, input: `{"createdAt":"2026-12-22T12:00:00Z","upload":` + direction + `,"download":` + direction + `}`},
		{name: "no download", input: `{"createdAt":"2026-12-22T12:00:00Z","upload":` + direction + `,"download":null}`, exit: 1},
		{name: "not a result", input: `nope`, exit: 1},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			command := exec.Command(os.Args[0], append([]string{"speed-test-image"}, tc.args...)...)
			command.Env = append(os.Environ(), runMainVariable+"=1")
			command.Stdin = strings.NewReader(tc.input)
			var stdout, stderr strings.Builder
			command.Stdout, command.Stderr = &stdout, &stderr
			_ = command.Run()

			if code := command.ProcessState.ExitCode(); code != tc.exit {
				t.Fatalf("expected exit code %d, got %d: %s", tc.exit, code, stderr.String())
			}
			if isImage := strings.HasPrefix(stdout.String(), "\x89PNG"); isImage != (tc.exit == 0) {
				t.Errorf("unexpected output of %d bytes", stdout.Len())
			}
			if (stderr.Len() > 0) != (tc.exit != 0) {
				t.Errorf("unexpected message: %q", stderr.String())
			}
		})
	}
}

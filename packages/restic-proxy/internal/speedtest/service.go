package speedtest

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json/v2"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"

	"restic-proxy/internal/client"
	"restic-proxy/internal/headers"
)

const (
	pieceBytes = 16 << 20

	minPings           = 5
	maxPings           = 20
	pingTime           = time.Second
	pingBudget         = 2500 * time.Millisecond
	pingInterval       = time.Second
	loadedPingInterval = 250 * time.Millisecond
	silenceLimit       = 8 * time.Second

	finishTimeout = 25 * time.Second
	maxErrorBody  = 64 << 10
)

var startRetries = retryPolicy{attempt: 3 * time.Second, pause: 250 * time.Millisecond, giveUp: 9 * time.Second}

type service struct {
	url        string
	token      string
	pingKey    string
	control    *http.Client
	data       *http.Client
	transports []*http.Transport
	sockets    *sockets
}

type startResponse struct {
	PingKey string `json:"pingKey"`
}

type finishRequest struct {
	RttMs             *float64 `json:"rttMs"`
	JitterMs          *float64 `json:"jitterMs"`
	LoadedRttMs       *float64 `json:"loadedRttMs"`
	ReceivedBytes     []int64  `json:"receivedBytes,omitempty"`
	OpenedConnections []int    `json:"openedConnections,omitempty"`
}

func newService(run client.SpeedTestRun, extraHeaders map[string]string) *service {
	connections := 1
	for _, stage := range run.Stages {
		connections = max(connections, stage.Connections)
	}

	control, data := NewTransport(2), NewTransport(connections)
	sockets := &sockets{dial: data.DialContext}
	data.DialContext = sockets.open

	return &service{
		url:        strings.TrimSuffix(run.Url, "/"),
		token:      run.Token,
		control:    &http.Client{Transport: headers.Wrap(control, extraHeaders)},
		data:       &http.Client{Transport: headers.Wrap(data, extraHeaders)},
		transports: []*http.Transport{control, data},
		sockets:    sockets,
	}
}

func NewTransport(connections int) *http.Transport {
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)

	return &http.Transport{
		Proxy:               http.ProxyFromEnvironment,
		DialContext:         (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		Protocols:           protocols,
		TLSClientConfig:     &tls.Config{DynamicRecordSizingDisabled: true},
		TLSHandshakeTimeout: 10 * time.Second,
		MaxConnsPerHost:     connections,
		MaxIdleConns:        connections,
		MaxIdleConnsPerHost: connections,
		IdleConnTimeout:     90 * time.Second,
		DisableCompression:  true,
	}
}

func (s *service) close() {
	for _, transport := range s.transports {
		transport.CloseIdleConnections()
	}
}

func (s *service) send(httpClient *http.Client, request *http.Request, expected int) (*http.Response, error) {
	if request.Header.Get("Authorization") == "" {
		request.Header.Set("Authorization", "Bearer "+s.token)
	}
	response, err := httpClient.Do(request)
	if err != nil {
		return nil, err
	}

	if response.StatusCode != expected {
		defer response.Body.Close()
		body, _ := io.ReadAll(io.LimitReader(response.Body, maxErrorBody))
		return nil, fmt.Errorf("speed test service: %w", &client.StatusError{Code: response.StatusCode, Status: response.Status, Body: body})
	}

	return response, nil
}

func (s *service) sendAndDrain(httpClient *http.Client, request *http.Request, expected int) error {
	response, err := s.send(httpClient, request, expected)
	if err != nil {
		return err
	}
	defer response.Body.Close()

	_, err = io.Copy(io.Discard, response.Body)
	return err
}

func (s *service) start(ctx context.Context) error {
	started, err := retry(ctx, startRetries, func(ctx context.Context) (startResponse, error) {
		var started startResponse
		request, err := http.NewRequestWithContext(ctx, http.MethodPost, s.url+"/v1/start", nil)
		if err != nil {
			return started, err
		}

		response, err := s.send(s.control, request, http.StatusOK)
		if err != nil {
			return started, err
		}
		defer response.Body.Close()

		return started, json.UnmarshalRead(response.Body, &started)
	})
	s.pingKey = started.PingKey
	return err
}

func (s *service) ping(ctx context.Context) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, s.url+"/v1/ping", nil)
	if err != nil {
		return err
	}

	request.Header.Set("Authorization", "Bearer "+s.pingKey)
	return s.sendAndDrain(s.control, request, http.StatusNoContent)
}

func (s *service) measureLatency(ctx context.Context) (latency, error) {
	ctx, cancel := context.WithTimeout(ctx, pingBudget)
	defer cancel()

	var rtts []time.Duration
	began := time.Now()
	for attempt := range maxPings {
		if attempt >= minPings && time.Since(began) >= pingTime {
			break
		}

		sent := time.Now()
		err := s.ping(ctx)
		elapsed := time.Since(sent)
		if endsTest(err) {
			return latency{}, err
		}
		if err == nil {
			rtts = append(rtts, elapsed)
		}
	}

	return latencyOf(rtts), nil
}

func (s *service) upload(ctx context.Context, piece []byte, meter *meter) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, s.url+"/v1/upload", nil)
	if err != nil {
		return err
	}

	request.Header.Set("Content-Type", "application/octet-stream")
	request.ContentLength = int64(len(piece))
	request.GetBody = func() (io.ReadCloser, error) {
		return io.NopCloser(&meteredReader{source: bytes.NewReader(piece), meter: meter}), nil
	}
	request.Body, _ = request.GetBody()
	return s.sendAndDrain(s.data, request, http.StatusNoContent)
}

type meteredReader struct {
	source io.Reader
	meter  *meter
}

func (reader *meteredReader) Read(buffer []byte) (int, error) {
	count, err := reader.source.Read(buffer)
	if count > 0 {
		reader.meter.add(count)
	}

	return count, err
}

func (s *service) download(ctx context.Context, buffer []byte, meter *meter, receiving *peak) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("%s/v1/download?bytes=%d", s.url, pieceBytes), nil)
	if err != nil {
		return err
	}

	response, err := s.send(s.data, request, http.StatusOK)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	defer receiving.enter()()

	for {
		count, err := response.Body.Read(buffer)
		if count > 0 {
			meter.add(count)
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

func (s *service) finish(ctx context.Context, report finishRequest) (client.SpeedTestMeasurement, error) {
	ctx, cancel := context.WithTimeout(ctx, finishTimeout)
	defer cancel()
	go s.watch(ctx, watcher{
		interval: pingInterval,
		progress: func() int64 { return 0 },
		isFinal:  func(error) bool { return false },
		stop:     func(error) { cancel() },
		timed:    func(time.Time, time.Duration) {},
	})

	var measurement client.SpeedTestMeasurement
	encoded, err := json.Marshal(report)
	if err != nil {
		return measurement, err
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodPost, s.url+"/v1/finish", bytes.NewReader(encoded))
	if err != nil {
		return measurement, err
	}
	request.Header.Set("Content-Type", "application/json")

	response, err := s.send(s.control, request, http.StatusOK)
	if err != nil {
		return measurement, err
	}
	defer response.Body.Close()

	return measurement, json.UnmarshalRead(response.Body, &measurement)
}

type watcher struct {
	interval time.Duration
	progress func() int64
	isFinal  func(error) bool
	stop     func(error)
	timed    func(sent time.Time, rtt time.Duration)
}

func (s *service) watch(ctx context.Context, watcher watcher) {
	lastSign, lastProgress := time.Now(), watcher.progress()
	for wait := watcher.interval; sleep(ctx, wait); {
		attempt, cancel := context.WithTimeout(ctx, silenceLimit)
		sent := time.Now()
		err := s.ping(attempt)
		elapsed := time.Since(sent)
		cancel()

		if watcher.isFinal(err) {
			watcher.stop(err)
			return
		}
		if err == nil {
			watcher.timed(sent, elapsed)
		}

		current := watcher.progress()
		if answered(err) || current >= lastProgress+minProgressBytes {
			lastSign, lastProgress = time.Now(), current
		}
		if time.Since(lastSign) > silenceLimit {
			watcher.stop(err)
			return
		}
		wait = max(0, watcher.interval-time.Since(sent))
	}
}

package yuccaapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"speed-test/internal/measure"

	"github.com/rs/zerolog/log"
)

const (
	requestTimeout = 5 * time.Second
	startAttempts  = 3
	finishAttempts = 5
)

var (
	ErrNotAllowed  = errors.New("yucca-api no longer allows this test to start")
	ErrUnknownTest = errors.New("yucca-api does not know this test")
)

type Result struct {
	RTTMs            *float64              `json:"rttMs"`
	JitterMs         *float64              `json:"jitterMs"`
	LoadedRTTMs      *float64              `json:"loadedRttMs"`
	MaxBitsPerSecond int64                 `json:"maxBitsPerSecond"`
	Stages           []measure.StageResult `json:"stages"`
}

type Client struct {
	endpoint   string
	secret     string
	client     *http.Client
	retryDelay time.Duration
}

func NewClient(yuccaAPIURL, internalSecret string) *Client {
	return &Client{
		endpoint:   strings.TrimSuffix(yuccaAPIURL, "/") + "/internal/speed-tests/",
		secret:     internalSecret,
		client:     &http.Client{Timeout: requestTimeout},
		retryDelay: 250 * time.Millisecond,
	}
}

// Start asks for the test's slot. yucca-api accepts repeats, so an answer that got lost is safe to ask for again. The lease
// counts from yucca-api's answer; counting from before the question can only end a test early, never late.
func (c *Client) Start(ctx context.Context, test string, direction measure.Direction) (leaseEnds time.Time, err error) {
	err = c.retry(ctx, test, startAttempts, func() (int, error) {
		asked := time.Now()
		status, body, err := c.post(ctx, test, "start", map[string]any{"direction": direction})
		if err != nil {
			return 0, err
		}
		switch status {
		case http.StatusOK:
		case http.StatusConflict, http.StatusNotFound:
			return status, ErrNotAllowed
		default:
			return status, fmt.Errorf("starting the test: unexpected status %d", status)
		}

		var lease struct {
			LeaseMs int64 `json:"leaseMs"`
		}
		if err := json.Unmarshal(body, &lease); err != nil {
			return status, fmt.Errorf("starting the test: %w", err)
		}
		leaseEnds = asked.Add(time.Duration(lease.LeaseMs) * time.Millisecond)
		return status, nil
	})
	return leaseEnds, err
}

// Finish reports how a direction ended; a nil result frees its slot and saves nothing. yucca-api accepts repeats, so an
// answer that got lost is safe to retry.
func (c *Client) Finish(ctx context.Context, test string, direction measure.Direction, result *Result) error {
	payload := struct {
		Direction measure.Direction `json:"direction"`
		Completed bool              `json:"completed"`
		Result    *Result           `json:"result,omitempty"`
	}{direction, result != nil, result}

	return c.retry(ctx, test, finishAttempts, func() (int, error) {
		status, _, err := c.post(ctx, test, "finish", payload)
		switch {
		case err != nil:
			return 0, err
		case status == http.StatusNoContent:
			return status, nil
		case status == http.StatusNotFound:
			return status, ErrUnknownTest
		default:
			return status, fmt.Errorf("finishing the test: unexpected status %d", status)
		}
	})
}

func (c *Client) retry(ctx context.Context, test string, attempts int, call func() (status int, err error)) error {
	delay := c.retryDelay
	for attempt := 1; ; attempt++ {
		status, err := call()
		refused := status >= 400 && status < 500 && status != http.StatusTooManyRequests
		if err == nil || refused || attempt == attempts {
			return err
		}
		log.Warn().Err(err).Str("speed_test", test).Int("attempt", attempt).Msg("yucca-api did not answer about a speed test; will retry")

		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
			delay *= 2
		}
	}
}

func (c *Client) post(ctx context.Context, test, action string, payload any) (int, []byte, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return 0, nil, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint+url.PathEscape(test)+"/"+action, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Internal-Secret", c.secret)

	resp, err := c.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	answer, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return 0, nil, err
	}
	return resp.StatusCode, answer, nil
}

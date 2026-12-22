package yuccaapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"speed-test/internal/measure"
)

const testID = "00000000-0000-0000-0000-000000000002"

func newAPI(t *testing.T, statuses ...int) (*Client, *[]string) {
	t.Helper()
	bodies := &[]string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Internal-Secret") != "secret" {
			t.Errorf("missing internal secret")
		}
		body, _ := io.ReadAll(r.Body)
		*bodies = append(*bodies, r.URL.Path+" "+string(body))
		status := statuses[min(len(*bodies), len(statuses))-1]
		w.WriteHeader(status)
		if status == http.StatusOK {
			_ = json.NewEncoder(w).Encode(map[string]int{"leaseMs": 34000})
		}
	}))
	t.Cleanup(server.Close)

	client := NewClient(server.URL+"/api/", "secret")
	client.retryDelay = time.Millisecond
	return client, bodies
}

func TestStart(t *testing.T) {
	client, bodies := newAPI(t, http.StatusOK)
	asked := time.Now()
	leaseEnds, err := client.Start(context.Background(), testID, measure.Upload)
	if lease := leaseEnds.Sub(asked); err != nil || lease < 34*time.Second || lease > 35*time.Second {
		t.Fatalf("got %s, %v", lease, err)
	}
	if want := "/api/internal/speed-tests/" + testID + `/start {"direction":"upload"}`; (*bodies)[0] != want {
		t.Errorf("sent %s, want %s", (*bodies)[0], want)
	}
}

func TestStartRefused(t *testing.T) {
	for _, status := range []int{http.StatusConflict, http.StatusNotFound} {
		client, _ := newAPI(t, status)
		if _, err := client.Start(context.Background(), testID, measure.Upload); !errors.Is(err, ErrNotAllowed) {
			t.Errorf("%d: got %v", status, err)
		}
	}

	client, _ := newAPI(t, http.StatusInternalServerError)
	if _, err := client.Start(context.Background(), testID, measure.Upload); err == nil || errors.Is(err, ErrNotAllowed) {
		t.Errorf("500: got %v", err)
	}
}

func TestStartRetries(t *testing.T) {
	cases := map[string]struct {
		statuses []int
		attempts int
		check    func(error) bool
	}{
		"recovers":     {[]int{500, 503, 200}, 3, func(err error) bool { return err == nil }},
		"gives up":     {[]int{500}, startAttempts, func(err error) bool { return err != nil && !errors.Is(err, ErrNotAllowed) }},
		"not its turn": {[]int{409}, 1, func(err error) bool { return errors.Is(err, ErrNotAllowed) }},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			client, bodies := newAPI(t, tc.statuses...)
			if _, err := client.Start(context.Background(), testID, measure.Upload); !tc.check(err) {
				t.Errorf("got %v", err)
			}
			if len(*bodies) != tc.attempts {
				t.Errorf("%d attempts, want %d", len(*bodies), tc.attempts)
			}
		})
	}
}

func TestStartAsksAgainWhenTheAnswerIsLost(t *testing.T) {
	var asked int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if asked++; asked == 1 {
			panic(http.ErrAbortHandler)
		}
		_ = json.NewEncoder(w).Encode(map[string]int{"leaseMs": 33000})
	}))
	defer server.Close()
	client := NewClient(server.URL, "secret")
	client.retryDelay = time.Millisecond

	leaseEnds, err := client.Start(context.Background(), testID, measure.Upload)
	if left := time.Until(leaseEnds); err != nil || asked != 2 || left < 30*time.Second || left > 33*time.Second {
		t.Errorf("asked %d times, %s left, %v", asked, left, err)
	}
}

func TestFinishBody(t *testing.T) {
	rtt, jitter, loaded := 23.4, 1.4, 85.2
	stages := []measure.StageResult{{Connections: 4, OpenedConnections: 4, BitsPerSecond: 412000000, Samples: []int64{412000000}}}
	cases := map[string]struct {
		result *Result
		want   string
	}{
		"completed": {
			&Result{RTTMs: &rtt, JitterMs: &jitter, LoadedRTTMs: &loaded, MaxBitsPerSecond: 1000000000, Stages: stages},
			`{"direction":"download","completed":true,"result":{"rttMs":23.4,"jitterMs":1.4,"loadedRttMs":85.2,"maxBitsPerSecond":1000000000,"stages":[` +
				`{"connections":4,"openedConnections":4,"bitsPerSecond":412000000,"capped":false,"samples":[412000000]}]}}`,
		},
		"abandoned": {nil, `{"direction":"download","completed":false}`},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			client, bodies := newAPI(t, http.StatusNoContent)
			if err := client.Finish(context.Background(), testID, measure.Download, tc.result); err != nil {
				t.Fatal(err)
			}
			if want := "/api/internal/speed-tests/" + testID + "/finish " + tc.want; (*bodies)[0] != want {
				t.Errorf("sent %s\nwant %s", (*bodies)[0], want)
			}
		})
	}
}

func TestFinishRetries(t *testing.T) {
	cases := map[string]struct {
		statuses []int
		attempts int
		check    func(error) bool
	}{
		"recovers":                {[]int{500, 503, 204}, 3, func(err error) bool { return err == nil }},
		"gives up":                {[]int{500}, finishAttempts, func(err error) bool { return err != nil }},
		"unknown test":            {[]int{404}, 1, func(err error) bool { return errors.Is(err, ErrUnknownTest) }},
		"a refusal is not a blip": {[]int{400}, 1, func(err error) bool { return err != nil }},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			client, bodies := newAPI(t, tc.statuses...)
			if err := client.Finish(context.Background(), testID, measure.Upload, nil); !tc.check(err) {
				t.Errorf("got %v", err)
			}
			if len(*bodies) != tc.attempts {
				t.Errorf("%d attempts, want %d", len(*bodies), tc.attempts)
			}
		})
	}
}

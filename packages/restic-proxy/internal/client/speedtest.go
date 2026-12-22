package client

import (
	"context"
	"encoding/json/jsontext"
	"net/http"
	"time"
)

type SpeedTestDirection string

const (
	SpeedTestUpload   SpeedTestDirection = "upload"
	SpeedTestDownload SpeedTestDirection = "download"
)

type SpeedTestState string

const (
	SpeedTestQueued    SpeedTestState = "queued"
	SpeedTestReady     SpeedTestState = "ready"
	SpeedTestRunning   SpeedTestState = "running"
	SpeedTestFinished  SpeedTestState = "finished"
	SpeedTestCancelled SpeedTestState = "cancelled"
	SpeedTestExpired   SpeedTestState = "expired"
)

type SpeedTest struct {
	Id                   string             `json:"id"`
	Direction            SpeedTestDirection `json:"direction"`
	State                SpeedTestState     `json:"state"`
	Position             *int               `json:"position"`
	EstimatedWaitSeconds *int               `json:"estimatedWaitSeconds"`
	PollAfterSeconds     float64            `json:"pollAfterSeconds"`
	Run                  *SpeedTestRun      `json:"run"`
	Result               jsontext.Value     `json:"result"`
}

type SpeedTestRun struct {
	Token            string           `json:"token"`
	Url              string           `json:"url"`
	MaxBitsPerSecond int64            `json:"maxBitsPerSecond"`
	Stages           []SpeedTestStage `json:"stages"`
}

type SpeedTestStage struct {
	Connections int   `json:"connections"`
	DurationMs  int64 `json:"durationMs"`
	WarmupMs    int64 `json:"warmupMs"`
}

type SpeedTestResult struct {
	CreatedAt time.Time             `json:"createdAt"`
	Upload    *SpeedTestMeasurement `json:"upload"`
	Download  *SpeedTestMeasurement `json:"download"`
}

type SpeedTestMeasurement struct {
	RttMs            *float64               `json:"rttMs"`
	JitterMs         *float64               `json:"jitterMs"`
	LoadedRttMs      *float64               `json:"loadedRttMs"`
	MaxBitsPerSecond int64                  `json:"maxBitsPerSecond"`
	Stages           []SpeedTestStageResult `json:"stages"`
}

type SpeedTestStageResult struct {
	Connections       int   `json:"connections"`
	OpenedConnections int   `json:"openedConnections"`
	BitsPerSecond     int64 `json:"bitsPerSecond"`
	Capped            bool  `json:"capped"`
}

func (client *Client) CreateSpeedTest(ctx context.Context, token string, trigger string, connections int) (SpeedTest, error) {
	payload := struct {
		Trigger     string `json:"trigger"`
		Connections int    `json:"connections"`
	}{Trigger: trigger, Connections: connections}

	var created SpeedTest
	err := client.send(ctx, http.MethodPost, "/speed-tests", token, payload, http.StatusCreated, &created)
	return created, err
}

func (client *Client) GetSpeedTest(ctx context.Context, token string, id string) (SpeedTest, error) {
	var test SpeedTest
	err := client.send(ctx, http.MethodGet, "/speed-tests/"+id, token, nil, http.StatusOK, &test)
	return test, err
}

func (client *Client) DeleteSpeedTest(ctx context.Context, token string, id string) error {
	return client.send(ctx, http.MethodDelete, "/speed-tests/"+id, token, nil, http.StatusNoContent, nil)
}

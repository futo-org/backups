package speedtest

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"io"
	"net/http"
	"sync"
	"time"

	"restic-proxy/internal/client"
	"restic-proxy/internal/meta"

	"github.com/rs/zerolog/log"
)

const (
	protocolVersion = 1

	joinTimeout     = 15 * time.Second
	leaveTimeout    = 1500 * time.Millisecond
	cancelGrace     = 1700 * time.Millisecond
	defaultPollWait = 2 * time.Second
	settleTime      = 4 * time.Second
	answerGrace     = time.Second
	printGrace      = 100 * time.Millisecond
)

// A place in the queue is lost after 10 s without a poll. With a 2 s poll interval, these start a fourth attempt before that.
var pollRetries = retryPolicy{attempt: 2 * time.Second, pause: 250 * time.Millisecond, giveUp: 10 * time.Second}

type Options struct {
	FindApi      func() (meta.Api, error)
	SessionToken string
	Headers      map[string]string
	Connections  int
	Automatic    bool
}

type Session struct {
	mu             sync.Mutex
	ctx            context.Context
	output         io.Writer
	isOutputStuck  bool
	outputFailed   func()
	options        Options
	api            client.Client
	testId         string
	isOver         bool
	finishedAt     time.Time
	finishError    error
	measured       map[client.SpeedTestDirection]bool
	stagesReported map[client.SpeedTestDirection]bool
}

func Start(ctx context.Context, output io.Writer, outputFailed func()) *Session {
	session := &Session{
		ctx:            ctx,
		output:         output,
		outputFailed:   outputFailed,
		measured:       map[client.SpeedTestDirection]bool{},
		stagesReported: map[client.SpeedTestDirection]bool{},
	}
	session.print(struct {
		Type    string `json:"type"`
		Version int    `json:"version"`
	}{"started", protocolVersion})
	return session
}

func (session *Session) Fail(failure *Failure) error {
	session.print(struct {
		Type string `json:"type"`
		*Failure
	}{"error", failure})
	return failure
}

func (session *Session) Run(options Options) error {
	ctx := session.ctx
	session.options = options
	lifetime, release := outlive(ctx, cancelGrace)
	defer release()

	err := session.run(ctx, lifetime)
	if err == nil {
		return nil
	}

	session.leave(lifetime)
	if ctx.Err() != nil {
		return ErrCancelled
	}

	log.Error().Err(err).Msg("Speed test failed")
	return session.Fail(failureFrom(err))
}

func (session *Session) run(ctx, lifetime context.Context) error {
	if session.options.SessionToken == "" {
		return &Failure{Reason: NotAllowed, Message: "No session token is configured"}
	}

	api, err := findApi(ctx, session.options.FindApi)
	if err != nil {
		return err
	}
	session.api = client.New(api)

	test, err := session.join(lifetime)
	if err != nil {
		return err
	}
	session.testId = test.Id

	for {
		wait := pollWait(test)
		switch test.State {
		case client.SpeedTestQueued:
			session.reportWaiting(test)
		case client.SpeedTestReady:
			if err := session.measure(ctx, test); err != nil {
				return err
			}
			wait = 0
		case client.SpeedTestRunning:
			if time.Since(session.finishedAt) > settleTime {
				return session.unfinished()
			}
		case client.SpeedTestFinished:
			session.isOver = true
			return session.reportResult(test.Result)
		case client.SpeedTestCancelled, client.SpeedTestExpired:
			session.isOver = true
			return endedEarly()
		}

		if !sleep(ctx, wait) {
			return ctx.Err()
		}
		if test, err = session.poll(ctx); err != nil {
			return err
		}
	}
}

func (session *Session) unfinished() error {
	if session.finishError != nil {
		return session.finishError
	}

	return endedEarly()
}

func findApi(ctx context.Context, find func() (meta.Api, error)) (meta.Api, error) {
	select {
	case found := <-inBackground(find):
		return found.value, found.err
	case <-ctx.Done():
		return meta.Api{}, ctx.Err()
	}
}

func (session *Session) join(lifetime context.Context) (client.SpeedTest, error) {
	ctx, cancel := context.WithTimeout(lifetime, joinTimeout)
	defer cancel()

	trigger := "manual"
	if session.options.Automatic {
		trigger = "automatic"
	}

	return session.api.CreateSpeedTest(ctx, session.options.SessionToken, trigger, session.options.Connections)
}

func (session *Session) poll(ctx context.Context) (client.SpeedTest, error) {
	test, err := retry(ctx, pollRetries, func(ctx context.Context) (client.SpeedTest, error) {
		return session.api.GetSpeedTest(ctx, session.options.SessionToken, session.testId)
	})
	if hasStatus(err, http.StatusNotFound) {
		session.isOver = true
		return test, endedEarly()
	}

	return test, err
}

func pollWait(test client.SpeedTest) time.Duration {
	if test.PollAfterSeconds <= 0 {
		return defaultPollWait
	}

	return time.Duration(test.PollAfterSeconds * float64(time.Second))
}

func (session *Session) leave(lifetime context.Context) {
	if session.testId == "" || session.isOver {
		return
	}

	ctx, cancel := context.WithTimeout(lifetime, leaveTimeout)
	defer cancel()
	if err := session.api.DeleteSpeedTest(ctx, session.options.SessionToken, session.testId); err != nil {
		log.Warn().Err(err).Msg("Could not tell the server that the speed test stopped")
	}
}

func (session *Session) measure(ctx context.Context, test client.SpeedTest) error {
	if session.measured[test.Direction] || test.Run == nil || len(test.Run.Stages) == 0 {
		return &Failure{Reason: Unavailable, Message: "The server sent a speed test that cannot be run"}
	}
	session.measured[test.Direction] = true

	service := newService(*test.Run, session.options.Headers)
	defer service.close()

	if err := service.start(ctx); err != nil {
		return err
	}

	latency, err := service.measureLatency(ctx)
	if err != nil {
		return err
	}

	transfer := newTransfer(service, test.Direction, *test.Run)
	if err := transfer.run(ctx, valueOrZero(latency.rtt), session.reportRunning(test.Direction)); err != nil {
		return err
	}

	measurement, err := session.finish(ctx, test.Direction, func(ctx context.Context) (client.SpeedTestMeasurement, error) {
		return service.finish(ctx, transfer.report(latency))
	})
	session.finishedAt, session.finishError = time.Now(), err
	if err != nil {
		// The server may have saved the measurement even though its answer never came. The next poll tells.
		log.Warn().Err(err).Msg("Could not confirm the end of the speed test")
		return ctx.Err()
	}

	session.reportStages(test.Direction, measurement)
	return nil
}

// The next direction may already be queued while the answer is held up, and its place needs polls to survive.
func (session *Session) finish(ctx context.Context, direction client.SpeedTestDirection, send func(context.Context) (client.SpeedTestMeasurement, error)) (client.SpeedTestMeasurement, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	answers := inBackground(func() (client.SpeedTestMeasurement, error) { return send(ctx) })

	for {
		select {
		case answer := <-answers:
			return answer.value, answer.err
		case <-time.After(defaultPollWait):
		}

		if session.hasLeft(ctx, direction) {
			break
		}
	}

	select {
	case answer := <-answers:
		return answer.value, answer.err
	case <-time.After(answerGrace):
		return client.SpeedTestMeasurement{}, context.DeadlineExceeded
	}
}

func (session *Session) hasLeft(ctx context.Context, direction client.SpeedTestDirection) bool {
	ctx, cancel := context.WithTimeout(ctx, pollRetries.attempt)
	defer cancel()
	test, err := session.api.GetSpeedTest(ctx, session.options.SessionToken, session.testId)
	return err == nil && (test.State != client.SpeedTestRunning || test.Direction != direction)
}

func valueOrZero[T any](value *T) T {
	if value == nil {
		var zero T
		return zero
	}

	return *value
}

func (session *Session) print(event any) bool {
	session.mu.Lock()
	defer session.mu.Unlock()
	if session.isOutputStuck {
		return false
	}

	writable, release := outlive(session.ctx, printGrace)
	defer release()
	written := inBackground(func() (int, error) {
		line, err := json.Marshal(event)
		if err != nil {
			return 0, err
		}

		return session.output.Write(append(line, '\n'))
	})

	select {
	case attempt := <-written:
		if attempt.err != nil {
			log.Error().Err(attempt.err).Msg("Could not report speed test progress")
			session.outputFailed()
		}
		return attempt.err == nil
	case <-writable.Done():
		session.isOutputStuck = true
		return false
	}
}

func (session *Session) reportWaiting(test client.SpeedTest) {
	session.print(struct {
		Type                 string                    `json:"type"`
		Direction            client.SpeedTestDirection `json:"direction"`
		Position             *int                      `json:"position"`
		EstimatedWaitSeconds *int                      `json:"estimatedWaitSeconds"`
	}{"waiting", test.Direction, test.Position, test.EstimatedWaitSeconds})
}

func (session *Session) reportRunning(direction client.SpeedTestDirection) func(progress) {
	return func(current progress) {
		session.print(struct {
			Type          string                    `json:"type"`
			Direction     client.SpeedTestDirection `json:"direction"`
			Connections   int                       `json:"connections"`
			BitsPerSecond int64                     `json:"bitsPerSecond"`
			ElapsedMs     int64                     `json:"elapsedMs"`
			TotalMs       int64                     `json:"totalMs"`
		}{"running", direction, current.connections, current.bitsPerSecond, current.elapsed.Milliseconds(), current.total.Milliseconds()})
	}
}

func (session *Session) reportStages(direction client.SpeedTestDirection, measurement client.SpeedTestMeasurement) {
	session.stagesReported[direction] = true
	for _, stage := range measurement.Stages {
		session.print(struct {
			Type      string                    `json:"type"`
			Direction client.SpeedTestDirection `json:"direction"`
			client.SpeedTestStageResult
			MaxBitsPerSecond int64 `json:"maxBitsPerSecond"`
		}{"stage", direction, stage, measurement.MaxBitsPerSecond})
	}
}

func (session *Session) reportResult(raw jsontext.Value) error {
	var result client.SpeedTestResult
	if len(raw) == 0 || raw.Kind() == 'n' {
		return &Failure{Reason: Unavailable, Message: "The server did not return the speed test result"}
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return &Failure{Reason: Unavailable, Message: "The server returned an unreadable speed test result"}
	}

	if result.Upload != nil && !session.stagesReported[client.SpeedTestUpload] {
		session.reportStages(client.SpeedTestUpload, *result.Upload)
	}
	if result.Download != nil && !session.stagesReported[client.SpeedTestDownload] {
		session.reportStages(client.SpeedTestDownload, *result.Download)
	}

	if !session.print(struct {
		Type   string         `json:"type"`
		Result jsontext.Value `json:"result"`
	}{"result", raw}) {
		return ErrCancelled
	}
	return nil
}

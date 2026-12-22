package speedtest

import (
	"context"
	"crypto/rand"
	"sync"
	"sync/atomic"
	"time"

	"restic-proxy/internal/client"

	"github.com/rs/zerolog/log"
)

const (
	tailBase           = 200 * time.Millisecond
	tailAllowance      = 10 * time.Second
	stallLimit         = 10 * time.Second
	stallCheckInterval = 500 * time.Millisecond
	minProgressBytes   = 4 << 10
	pieceRetryDelay    = 200 * time.Millisecond
	maxFailuresInARow  = 10
	reportInterval     = 500 * time.Millisecond
	cappedFraction     = 0.95
	readBufferBytes    = 256 << 10
)

var uploadPiece = sync.OnceValue(func() []byte {
	piece := make([]byte, pieceBytes)
	_, _ = rand.Read(piece)
	return piece
})

type progress struct {
	connections   int
	bitsPerSecond int64
	elapsed       time.Duration
	total         time.Duration
}

type transfer struct {
	service          *service
	direction        client.SpeedTestDirection
	stages           []client.SpeedTestStage
	maxBitsPerSecond int64
	meter            *meter
	workers          int
	connections      atomic.Int64
	failingWorkers   atomic.Int64
	lastError        atomic.Pointer[error]
	receiving        peak
	loaded           loadedLatency
	opened           []int
}

func newTransfer(service *service, direction client.SpeedTestDirection, run client.SpeedTestRun) *transfer {
	t := &transfer{
		service:          service,
		direction:        direction,
		stages:           run.Stages,
		maxBitsPerSecond: run.MaxBitsPerSecond,
	}
	t.meter = newMeter(t.duration() + tailAllowance)
	return t
}

func (t *transfer) duration() time.Duration {
	total := time.Duration(0)
	for _, stage := range t.stages {
		total += milliseconds(stage.DurationMs)
	}

	return total
}

func milliseconds(count int64) time.Duration {
	return time.Duration(count) * time.Millisecond
}

func (t *transfer) run(parent context.Context, rtt time.Duration, report func(progress)) error {
	ctx, stop := context.WithCancelCause(parent)
	defer stop(nil)

	if t.direction == client.SpeedTestUpload {
		uploadPiece()
	}

	go t.service.watch(ctx, watcher{
		interval: loadedPingInterval,
		progress: t.deliveredBytes,
		isFinal:  endsTest,
		stop:     stop,
		timed:    t.loaded.add,
	})
	go t.stopWhenStalled(ctx, stop)
	t.open(ctx, stop, t.stages[0].Connections)
	if err := t.awaitFirstByte(ctx); err != nil {
		return err
	}

	stopReporting := t.reportEvery(ctx, reportInterval, report)
	defer stopReporting()

	end := time.Duration(0)
	t.receiving.take()
	for i, stage := range t.stages {
		t.open(ctx, stop, stage.Connections)
		warm := end + milliseconds(stage.WarmupMs)
		end += milliseconds(stage.DurationMs)

		if !t.sleepUntil(ctx, warm) {
			return context.Cause(ctx)
		}
		if i == 0 {
			t.loaded.begin()
		}
		before := t.deliveredBytes()
		if !t.sleepUntil(ctx, end) {
			return context.Cause(ctx)
		}
		t.opened = append(t.opened, t.receiving.take())

		if t.isCapped(bitsPerSecond(t.deliveredBytes()-before, end-warm)) {
			break
		}
	}

	stopReporting()
	if !t.sleepUntil(ctx, end+tailBase+2*rtt) {
		return context.Cause(ctx)
	}

	return nil
}

func bitsPerSecond(bytes int64, duration time.Duration) int64 {
	return max(0, int64(float64(bytes)*8/duration.Seconds()))
}

func (t *transfer) isCapped(bitsPerSecond int64) bool {
	return t.maxBitsPerSecond > 0 && float64(bitsPerSecond) >= cappedFraction*float64(t.maxBitsPerSecond)
}

func (t *transfer) open(ctx context.Context, stop context.CancelCauseFunc, connections int) {
	t.connections.Store(int64(connections))
	for ; t.workers < connections; t.workers++ {
		go t.work(ctx, stop)
	}
}

func (t *transfer) work(ctx context.Context, stop context.CancelCauseFunc) {
	sendPiece := t.pieceSender()
	failuresInARow := 0
	for ctx.Err() == nil {
		err := sendPiece(ctx)
		if ctx.Err() != nil {
			return
		}
		if err == nil {
			if failuresInARow >= maxFailuresInARow {
				t.failingWorkers.Add(-1)
			}
			failuresInARow = 0
			t.lastError.Store(nil)
			continue
		}

		failuresInARow++
		if failuresInARow == maxFailuresInARow {
			t.failingWorkers.Add(1)
		}
		if endsTest(err) || t.failingWorkers.Load() >= t.connections.Load() {
			stop(err)
			return
		}

		log.Debug().Err(err).Str("direction", string(t.direction)).Msg("Speed test request failed, retrying")
		t.lastError.Store(&err)
		sleep(ctx, pieceRetryDelay)
	}
}

func (t *transfer) pieceSender() func(context.Context) error {
	if t.direction == client.SpeedTestUpload {
		return func(ctx context.Context) error { return t.service.upload(ctx, uploadPiece(), t.meter) }
	}

	buffer := make([]byte, readBufferBytes)
	return func(ctx context.Context) error { return t.service.download(ctx, buffer, t.meter, &t.receiving) }
}

func (t *transfer) stopWhenStalled(ctx context.Context, stop context.CancelCauseFunc) {
	delivered, deliveredAt := t.deliveredBytes(), time.Now()
	for sleep(ctx, stallCheckInterval) {
		if current := t.deliveredBytes(); current >= delivered+minProgressBytes {
			delivered, deliveredAt = current, time.Now()
		}
		if time.Since(deliveredAt) > stallLimit {
			stop(t.stallError())
			return
		}
	}
}

func (t *transfer) stallError() error {
	if lastError := t.lastError.Load(); lastError != nil {
		return *lastError
	}

	return context.DeadlineExceeded
}

func (t *transfer) awaitFirstByte(ctx context.Context) error {
	select {
	case <-t.meter.started:
		return nil
	case <-ctx.Done():
		return context.Cause(ctx)
	}
}

func (t *transfer) sleepUntil(ctx context.Context, elapsed time.Duration) bool {
	return sleep(ctx, time.Until(t.meter.start.Add(elapsed)))
}

func (t *transfer) reportEvery(ctx context.Context, interval time.Duration, report func(progress)) func() {
	ctx, cancel := context.WithCancel(ctx)
	var reporting sync.WaitGroup
	reporting.Go(func() {
		var delivered [3]int64
		for tick := 1; t.sleepUntil(ctx, time.Duration(tick)*interval); tick++ {
			delivered = [3]int64{delivered[1], delivered[2], t.deliveredBytes()}
			report(progress{
				connections:   int(t.connections.Load()),
				bitsPerSecond: bitsPerSecond(delivered[2]-delivered[0], time.Duration(min(tick, 2))*interval),
				elapsed:       time.Duration(tick) * interval,
				total:         t.duration(),
			})
		}
	})

	return func() {
		cancel()
		reporting.Wait()
	}
}

func (t *transfer) deliveredBytes() int64 {
	return t.meter.total() - t.service.sockets.queuedBytes()
}

func (t *transfer) report(latency latency) finishRequest {
	report := finishRequest{
		RttMs:       inMilliseconds(latency.rtt),
		JitterMs:    inMilliseconds(latency.jitter),
		LoadedRttMs: inMilliseconds(t.loaded.median()),
	}
	if t.direction == client.SpeedTestDownload {
		report.ReceivedBytes = t.meter.bucketsUntil(time.Since(t.meter.start))
		report.OpenedConnections = t.opened
	}

	return report
}

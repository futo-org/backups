package session

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"speed-test/internal/auth"
	"speed-test/internal/measure"
	"speed-test/internal/yuccaapi"
)

const gigabit = 1_000_000_000

var twoStages = []measure.Stage{
	{Connections: 4, DurationMs: 6000, WarmupMs: 2000},
	{Connections: 8, DurationMs: 5000, WarmupMs: 1000},
}

type fakeAPI struct {
	lease     time.Duration
	answerIn  time.Duration
	startErr  error
	finishErr error

	mu       sync.Mutex
	starts   int
	finishes []*yuccaapi.Result
}

func (a *fakeAPI) Start(context.Context, string, measure.Direction) (time.Time, error) {
	leaseEnds := time.Now().Add(a.lease)
	time.Sleep(a.answerIn)
	a.mu.Lock()
	defer a.mu.Unlock()
	a.starts++
	return leaseEnds, a.startErr
}

func (a *fakeAPI) Finish(_ context.Context, _ string, _ measure.Direction, result *yuccaapi.Result) error {
	time.Sleep(time.Millisecond)
	a.mu.Lock()
	defer a.mu.Unlock()
	a.finishes = append(a.finishes, result)
	return a.finishErr
}

type fixture struct {
	*Registry
	api      *fakeAPI
	grant    auth.Grant
	mu       sync.Mutex
	outcomes []Outcome
}

func newFixture(direction measure.Direction) *fixture {
	f := &fixture{
		api: &fakeAPI{lease: 34 * time.Second, answerIn: time.Millisecond},
		grant: auth.Grant{
			User: "user", Test: "test", Direction: direction, MaxBitsPerSecond: 10 * gigabit, Stages: twoStages,
		},
	}
	f.Registry = NewRegistry(f.api, 10*gigabit, func(_ measure.Direction, outcome Outcome) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.outcomes = append(f.outcomes, outcome)
	})
	return f
}

func (f *fixture) start(t *testing.T) *Session {
	t.Helper()
	if _, err := f.Start(context.Background(), f.grant); err != nil {
		t.Fatalf("start: %v", err)
	}
	s, err := f.Get(f.grant)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	time.Sleep(time.Millisecond)
	return s
}

func (f *fixture) expectOutcome(t *testing.T, want Outcome) {
	t.Helper()
	synctest.Wait()
	f.mu.Lock()
	defer f.mu.Unlock()
	if !reflect.DeepEqual(f.outcomes, []Outcome{want}) {
		t.Errorf("outcomes %v, want just %q", f.outcomes, want)
	}
	if len(f.api.finishes) != 1 {
		t.Fatalf("yucca-api was told %d times", len(f.api.finishes))
	}
	if completed := f.api.finishes[0] != nil; completed != (want == OutcomeCompleted) {
		t.Errorf("yucca-api was told completed=%v", completed)
	}
	if !f.Idle() {
		t.Error("the test is still registered")
	}
}

func noDeadline(time.Time) error { return nil }

func open(t *testing.T, s *Session) *Transfer {
	t.Helper()
	transfer, err := s.Begin(context.Background(), noDeadline)
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	return transfer
}

// blockedClient holds a transfer open until its deadline passes, like a read or write on a connection that has gone quiet.
func blockedClient(t *testing.T, s *Session) (cutOff <-chan time.Time) {
	t.Helper()
	deadlines := make(chan time.Time, 2)
	transfer, err := s.Begin(context.Background(), func(at time.Time) error {
		deadlines <- at
		return nil
	})
	if err != nil {
		t.Fatalf("begin: %v", err)
	}

	cut := make(chan time.Time, 1)
	go func() {
		defer transfer.Close()
		timer := time.NewTimer(time.Until(<-deadlines))
		for {
			select {
			case at := <-deadlines:
				timer.Reset(time.Until(at))
			case at := <-timer.C:
				cut <- at
				return
			}
		}
	}()
	return cut
}

func TestIdleTestIsAbandoned(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		s := f.start(t)
		time.Sleep(2900 * time.Millisecond)
		if err := s.Touch(); err != nil {
			t.Fatal("ended before 3 s without a request")
		}
		time.Sleep(2900 * time.Millisecond)
		open(t, s).Close()
		time.Sleep(2900 * time.Millisecond)
		if s.Touch() != nil {
			t.Fatal("ended before 3 s without a request")
		}
		time.Sleep(3100 * time.Millisecond)
		f.expectOutcome(t, OutcomeIdle)
		if _, err := f.Get(f.grant); !errors.Is(err, ErrNotRunning) {
			t.Errorf("got %v", err)
		}
	})
}

func TestAnOpenTransferIsActivity(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		s := f.start(t)
		transfer := open(t, s)
		time.Sleep(20 * time.Second)
		if err := s.Touch(); err != nil {
			t.Fatal("ended while a piece was still arriving")
		}
		transfer.Close()
		time.Sleep(2900 * time.Millisecond)
		if s.Touch() != nil {
			t.Fatal("ended before 3 s without a request")
		}
		time.Sleep(3100 * time.Millisecond)
		f.expectOutcome(t, OutcomeIdle)
	})
}

func TestDeadlineCutsOffABlockedClient(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Download)
		began := time.Now()
		cutOff := blockedClient(t, f.start(t))
		time.Sleep(33 * time.Second)
		f.expectOutcome(t, OutcomeDeadline)
		if at := (<-cutOff).Sub(began); at != 32*time.Second {
			t.Errorf("cut off after %s, want 2 s before the 34 s lease ends", at)
		}
	})
}

func TestLeaseShorterThanTheMargin(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		f.api.lease = time.Second
		if _, err := f.Start(context.Background(), f.grant); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Second)
		f.expectOutcome(t, OutcomeDeadline)
	})
}

func TestStartReturnsWhatIsLeftOfTheLease(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		f.api.answerIn = 3 * time.Second
		lease, err := f.Start(context.Background(), f.grant)
		if err != nil || lease.Remaining != 31*time.Second {
			t.Errorf("got %s, %v, want the 34 s lease less the 3 s it took to answer", lease.Remaining, err)
		}
		time.Sleep(4 * time.Second)
		f.expectOutcome(t, OutcomeIdle)
	})
}

func TestStartIsRepeatable(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		var together sync.WaitGroup
		for range 5 {
			together.Go(func() {
				if _, err := f.Start(context.Background(), f.grant); err != nil {
					t.Errorf("start: %v", err)
				}
			})
		}
		together.Wait()
		time.Sleep(2 * time.Second)

		lease, err := f.Start(context.Background(), f.grant)
		if err != nil || lease.Remaining > 32*time.Second || lease.Remaining < 31*time.Second {
			t.Errorf("repeated start: %s, %v", lease.Remaining, err)
		}
		if err := f.Ping(lease.PingKey); err != nil {
			t.Errorf("ping with the key of a repeated start: %v", err)
		}
		if f.api.starts != 1 {
			t.Errorf("yucca-api was asked %d times", f.api.starts)
		}
		time.Sleep(4 * time.Second)
		f.expectOutcome(t, OutcomeIdle)
	})
}

func TestRefusedStartLeavesNothingBehind(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		f.api.startErr = yuccaapi.ErrNotAllowed
		if _, err := f.Start(context.Background(), f.grant); !errors.Is(err, yuccaapi.ErrNotAllowed) {
			t.Fatalf("got %v", err)
		}
		if _, err := f.Get(f.grant); !errors.Is(err, ErrNotRunning) {
			t.Errorf("got %v", err)
		}
		if !f.Idle() || len(f.api.finishes) != 0 {
			t.Error("a test that never started must not be reported")
		}
	})
}

func TestParallelRequestLimit(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		s := f.start(t)
		transfers := []*Transfer{}
		for range 8 {
			transfers = append(transfers, open(t, s))
		}
		if _, err := s.Begin(context.Background(), noDeadline); !errors.Is(err, ErrTooManyRequests) {
			t.Fatalf("ninth request: got %v", err)
		}

		go func() {
			time.Sleep(slotPatience / 2)
			transfers[0].Close()
		}()
		transfers[0] = open(t, s)

		for _, transfer := range transfers {
			transfer.Close()
		}
		time.Sleep(4 * time.Second)
		f.expectOutcome(t, OutcomeIdle)
	})
}

func TestUploadIsMeasuredFromItsFirstByte(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		s := f.start(t)
		transfers := []*Transfer{}
		for range 4 {
			transfers = append(transfers, open(t, s))
		}
		time.Sleep(1234 * time.Millisecond)

		began := time.Now()
		for time.Since(began) < 11300*time.Millisecond {
			if time.Since(began) == 6*time.Second-100*time.Millisecond {
				for range 3 {
					transfers = append(transfers, open(t, s))
				}
			}
			transfers[0].Count(125_000)
			time.Sleep(10 * time.Millisecond)
		}
		for _, transfer := range transfers {
			transfer.Close()
		}

		rtt, jitter, loaded := 12.5, 0.8, 40.5
		result, err := f.Finish(f.grant, Report{RTTMs: &rtt, JitterMs: &jitter, LoadedRTTMs: &loaded})
		if err != nil {
			t.Fatal(err)
		}
		speeds := []int64{100_000_000, 100_000_000, 100_000_000, 100_000_000}
		want := yuccaapi.Result{RTTMs: &rtt, JitterMs: &jitter, LoadedRTTMs: &loaded, MaxBitsPerSecond: 10 * gigabit, Stages: []measure.StageResult{
			{Connections: 4, OpenedConnections: 4, BitsPerSecond: 100_000_000, Samples: speeds},
			{Connections: 8, OpenedConnections: 7, BitsPerSecond: 100_000_000, Samples: speeds},
		}}
		if !reflect.DeepEqual(result, want) {
			t.Errorf("got  %+v\nwant %+v", result, want)
		}
		f.expectOutcome(t, OutcomeCompleted)
		if !reflect.DeepEqual(*f.api.finishes[0], want) {
			t.Errorf("yucca-api got %+v", *f.api.finishes[0])
		}
	})
}

func TestUploadCoverageEndsWithTheLastTransfer(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		s := f.start(t)
		transfer := open(t, s)
		for range 1000 {
			transfer.Count(125_000)
			time.Sleep(10 * time.Millisecond)
		}
		transfer.Close()
		time.Sleep(time.Second)

		result, err := f.Finish(f.grant, Report{})
		if err != nil {
			t.Fatal(err)
		}
		if len(result.Stages) != 2 || result.Stages[1].BitsPerSecond != 100_000_000 || len(result.Stages[1].Samples) != 3 {
			t.Errorf("got %+v", result.Stages)
		}
	})
}

func TestSpeedLimitIsTheLowerOfTokenAndService(t *testing.T) {
	for token, want := range map[int64]int64{gigabit: gigabit, 40 * gigabit: 10 * gigabit} {
		synctest.Test(t, func(t *testing.T) {
			f := newFixture(measure.Download)
			f.grant.MaxBitsPerSecond = token
			s := f.start(t)
			transfer := open(t, s)

			began := time.Now()
			var sent int64
			for time.Since(began) < 11*time.Second {
				if err := transfer.Pace(context.Background(), MaxChunkBytes); err != nil {
					t.Fatal(err)
				}
				transfer.Count(MaxChunkBytes)
				sent += MaxChunkBytes
			}
			transfer.Close()

			received := make([]int64, 110)
			for i := range received {
				received[i] = sent / 110
			}
			result, err := f.Finish(f.grant, Report{ReceivedBytes: received})
			if err != nil {
				t.Fatal(err)
			}
			stage := result.Stages[0]
			if result.MaxBitsPerSecond != want || !stage.Capped || stage.BitsPerSecond > want*101/100 {
				t.Errorf("limit %d, stage %+v, want a stage capped at %d", result.MaxBitsPerSecond, stage, want)
			}
		})
	}
}

func TestDownloadReport(t *testing.T) {
	even := func(each int64, buckets int) []int64 {
		counts := make([]int64, buckets)
		for i := range counts {
			counts[i] = each
		}
		return counts
	}
	cases := map[string]struct {
		received []int64
		err      error
		stages   int
	}{
		"all of it":                 {even(10_000, 110), nil, 2},
		"less than was sent":        {even(9_000, 110), nil, 2},
		"one byte too many":         {append(even(10_000, 110), 1), ErrTooManyReceived, 0},
		"counts that overflow":      {[]int64{1 << 62, 1 << 62, 1 << 62}, ErrTooManyReceived, 0},
		"stopped in the last stage": {even(10_000, 80), nil, 1},
		"stopped at once":           {even(10_000, 5), ErrNothingMeasured, 0},
		"no counts":                 {nil, ErrNothingMeasured, 0},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				f := newFixture(measure.Download)
				transfer := open(t, f.start(t))
				transfer.Count(1_100_000)
				time.Sleep(11 * time.Second)
				transfer.Close()

				result, err := f.Finish(f.grant, Report{ReceivedBytes: tc.received})
				if !errors.Is(err, tc.err) || len(result.Stages) != tc.stages {
					t.Errorf("got %+v, %v", result, err)
				}
				outcome := OutcomeCompleted
				if tc.err != nil {
					outcome = OutcomeRejected
				}
				f.expectOutcome(t, outcome)
			})
		})
	}
}

func TestFinishCountsWhatACutOffWriteSent(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Download)
		s := f.start(t)
		cut := make(chan struct{})
		calls := 0
		transfer, err := s.Begin(context.Background(), func(time.Time) error {
			if calls++; calls == 2 {
				close(cut)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		go func() {
			defer transfer.Close()
			<-cut
			time.Sleep(10 * time.Millisecond)
			transfer.Count(6_000)
		}()
		transfer.StartClock()
		time.Sleep(6 * time.Second)

		received := make([]int64, 60)
		for i := range received {
			received[i] = 100
		}
		if _, err := f.Finish(f.grant, Report{ReceivedBytes: received}); err != nil {
			t.Errorf("refused bytes that were sent: %v", err)
		}
	})
}

func TestFinishTwice(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		f.start(t)
		_, _ = f.Finish(f.grant, Report{})
		if _, err := f.Finish(f.grant, Report{}); !errors.Is(err, ErrNotRunning) {
			t.Errorf("got %v", err)
		}
		f.expectOutcome(t, OutcomeRejected)
	})
}

func TestUnreportedFinish(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		f.api.finishErr = errors.New("down")
		transfer := open(t, f.start(t))
		for range 110 {
			transfer.Count(1000)
			time.Sleep(100 * time.Millisecond)
		}
		transfer.Close()
		if _, err := f.Finish(f.grant, Report{}); err == nil {
			t.Error("the client must hear that the result was not saved")
		}
		if !reflect.DeepEqual(f.outcomes, []Outcome{OutcomeUnreported}) || !f.Idle() {
			t.Errorf("outcomes %v", f.outcomes)
		}
	})
}

func TestExactlyOneOutcome(t *testing.T) {
	rivals := map[string]struct {
		lease   time.Duration
		prepare func(t *testing.T, f *fixture, s *Session) (strikes time.Time)
		outcome Outcome
	}{
		"idle": {34 * time.Second, func(_ *testing.T, _ *fixture, s *Session) time.Time {
			return s.lastRequestAt.Add(idleLimit)
		}, OutcomeIdle},
		"deadline": {5 * time.Second, func(t *testing.T, _ *fixture, s *Session) time.Time {
			blockedClient(t, s)
			return s.deadline
		}, OutcomeDeadline},
		"shutdown": {34 * time.Second, func(t *testing.T, f *fixture, s *Session) time.Time {
			blockedClient(t, s)
			timeout := time.Now().Add(3 * time.Second)
			ctx, cancel := context.WithDeadline(context.Background(), timeout)
			go func() {
				defer cancel()
				f.Drain(ctx)
			}()
			return timeout
		}, OutcomeShutdown},
	}
	for name, rival := range rivals {
		t.Run(name, func(t *testing.T) {
			won := map[Outcome]int{}
			for range 200 {
				synctest.Test(t, func(t *testing.T) {
					f := newFixture(measure.Upload)
					f.api.lease = rival.lease
					strikes := rival.prepare(t, f, f.start(t))

					var together sync.WaitGroup
					for range 4 {
						together.Go(func() {
							time.Sleep(time.Until(strikes))
							_, _ = f.Finish(f.grant, Report{})
						})
					}
					together.Wait()
					time.Sleep(time.Second)
					synctest.Wait()

					if len(f.api.finishes) != 1 || len(f.outcomes) != 1 {
						t.Fatalf("yucca-api was told %d times, outcomes %v", len(f.api.finishes), f.outcomes)
					}
					won[f.outcomes[0]]++
				})
			}
			if won[rival.outcome]+won[OutcomeRejected] != 200 {
				t.Errorf("outcomes %v, want only %q and %q", won, rival.outcome, OutcomeRejected)
			}
			t.Logf("outcomes %v", won)
		})
	}
}

func TestDrain(t *testing.T) {
	t.Run("lets a running test finish", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f := newFixture(measure.Upload)
			s := f.start(t)
			f.BeginDrain()

			other := f.grant
			other.Test = "other"
			if _, err := f.Start(context.Background(), other); !errors.Is(err, ErrDraining) {
				t.Errorf("new test while draining: %v", err)
			}

			drained := make(chan struct{})
			go func() {
				defer close(drained)
				ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
				defer cancel()
				f.Drain(ctx)
			}()
			for range 12 {
				transfer := open(t, s)
				transfer.Count(1000)
				time.Sleep(time.Second)
				transfer.Close()
			}
			select {
			case <-drained:
				t.Fatal("drained with a test running")
			default:
			}
			if _, err := f.Finish(f.grant, Report{}); err != nil {
				t.Errorf("finish: %v", err)
			}
			<-drained
			f.expectOutcome(t, OutcomeCompleted)
		})
	})

	t.Run("ends what is left at the timeout", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f := newFixture(measure.Upload)
			cutOff := blockedClient(t, f.start(t))
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			f.Drain(ctx)
			<-cutOff
			f.expectOutcome(t, OutcomeShutdown)
		})
	})
}

func TestStartThatOutlastsTheShutdown(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		started := make(chan error)
		go func() {
			_, err := f.Start(context.Background(), f.grant)
			started <- err
		}()
		synctest.Wait()

		expired, cancel := context.WithCancel(context.Background())
		cancel()
		go f.Drain(expired)
		if err := <-started; !errors.Is(err, ErrDraining) {
			t.Errorf("got %v", err)
		}
		f.expectOutcome(t, OutcomeShutdown)
	})
}

func TestDownloadOpenedConnectionsComeFromTheClient(t *testing.T) {
	cases := map[string]struct {
		reported []int
		want     []int
	}{
		"more than were seen here":        {[]int{4, 7}, []int{4, 7}},
		"more than the stage asked for":   {[]int{9, 99}, []int{4, 8}},
		"fewer than were seen here":       {[]int{0, 0}, []int{1, 1}},
		"nothing, or only the first":      {[]int{3}, []int{3, 1}},
		"more stages than the test holds": {[]int{4, 8, 16}, []int{4, 8}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				f := newFixture(measure.Download)
				transfer := open(t, f.start(t))
				transfer.Count(1_100_000)
				time.Sleep(11 * time.Second)
				transfer.Close()

				result, err := f.Finish(f.grant, Report{ReceivedBytes: make([]int64, 110), OpenedConnections: tc.reported})
				if err != nil {
					t.Fatal(err)
				}
				got := []int{}
				for _, stage := range result.Stages {
					got = append(got, stage.OpenedConnections)
				}
				if !slices.Equal(got, tc.want) {
					t.Errorf("got %v, want %v", got, tc.want)
				}
			})
		})
	}
}

func TestDownloadCoverageIsBoundedByTheTest(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Download)
		transfer := open(t, f.start(t))
		transfer.StartClock()
		time.Sleep(7 * time.Second)
		transfer.Count(1000)
		transfer.Close()
		result, err := f.Finish(f.grant, Report{ReceivedBytes: make([]int64, 110)})
		if err != nil || len(result.Stages) != 1 {
			t.Errorf("a 7 s test was given %d stages, %v", len(result.Stages), err)
		}
	})

	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Download)
		f.start(t)
		if _, err := f.Finish(f.grant, Report{ReceivedBytes: make([]int64, 110)}); !errors.Is(err, ErrNothingMeasured) {
			t.Errorf("a test without a download: got %v", err)
		}
	})
}

func TestCountsFromBeforeTheClockLandInTheFirstBucket(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		s := f.start(t)
		s.firstByteAt.Store(int64(time.Second))
		transfer := open(t, s)
		transfer.Count(1000)
		if got := s.buckets[0].Load(); got != 1000 {
			t.Errorf("first bucket has %d bytes", got)
		}
		transfer.Close()
		time.Sleep(4 * time.Second)
		f.expectOutcome(t, OutcomeIdle)
	})
}

func TestTrafficMeter(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(measure.Upload)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		go f.MeterTraffic(ctx)

		transfer := open(t, f.start(t))
		for range 25 {
			transfer.Count(1_250_000)
			time.Sleep(100 * time.Millisecond)
		}
		traffic := f.Traffic(measure.Upload)
		if traffic.BitsPerSecond() != 100_000_000 || traffic.Total() != 31_250_000 {
			t.Errorf("got %d bit/s, %d bytes", traffic.BitsPerSecond(), traffic.Total())
		}
		if f.Running(measure.Upload) != 1 || f.Running(measure.Download) != 0 {
			t.Error("wrong number of running tests")
		}
		transfer.Close()
		time.Sleep(4 * time.Second)
		if traffic.BitsPerSecond() != 0 || f.Running(measure.Upload) != 0 {
			t.Errorf("after the test: %d bit/s", traffic.BitsPerSecond())
		}
		if traffic.PeakBitsPerSecond() != 100_000_000 {
			t.Errorf("after the test: peak of %d bit/s", traffic.PeakBitsPerSecond())
		}
		time.Sleep(peakSeconds * time.Second)
		if traffic.PeakBitsPerSecond() != 0 {
			t.Errorf("a minute later: peak of %d bit/s", traffic.PeakBitsPerSecond())
		}
	})
}

package session

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"speed-test/internal/auth"
	"speed-test/internal/measure"
	"speed-test/internal/ratelimit"
	"speed-test/internal/yuccaapi"

	"github.com/rs/zerolog/log"
)

const (
	leaseMargin = 2 * time.Second
	idleLimit   = 3 * time.Second

	// A connection's next request can overtake the end of its previous one, so a full test waits this long for a place.
	slotPatience = 250 * time.Millisecond

	// Timers are too coarse for shorter waits; the limiter carries what was not waited for into the next one.
	shortestWait = 500 * time.Microsecond

	unwindLimit = time.Second

	chunkRound    = 20 * time.Millisecond
	minChunkBytes = 16 << 10
	MaxChunkBytes = 256 << 10
)

var (
	ErrNotRunning      = errors.New("no running test for this token")
	ErrTooManyRequests = errors.New("more parallel requests than the largest stage allows")
	ErrTooManyReceived = errors.New("receivedBytes adds up to more than was sent")
	ErrNothingMeasured = errors.New("no stage ran long enough to be measured")
)

type Outcome string

const (
	OutcomeCompleted  Outcome = "completed"
	OutcomeIdle       Outcome = "idle"
	OutcomeDeadline   Outcome = "deadline"
	OutcomeRejected   Outcome = "rejected"
	OutcomeShutdown   Outcome = "shutdown"
	OutcomeUnreported Outcome = "unreported"
)

type Report struct {
	RTTMs             *float64
	JitterMs          *float64
	LoadedRTTMs       *float64
	ReceivedBytes     []int64
	OpenedConnections []int
}

// Lease carries a short key for pings. A token is over 5 kB, which would slow the pings and the transfer beside them on a
// slow line.
type Lease struct {
	Remaining time.Duration
	PingKey   string
}

type Session struct {
	grant     auth.Grant
	pingKey   string
	limit     int64
	limiters  []*ratelimit.Limiter
	traffic   *Traffic
	startedAt time.Time
	leaseEnds time.Time
	deadline  time.Time

	firstByteAt atomic.Int64
	moved       atomic.Int64
	buckets     []atomic.Int64

	slots     chan struct{}
	done      chan struct{}
	transfers sync.WaitGroup

	mu             sync.Mutex
	ended          bool
	open           map[*Transfer]struct{}
	lastRequestAt  time.Time
	lastTransferAt time.Time
	endedAt        time.Time
	parallel       parallelism
}

func newSession(grant auth.Grant, limit int64, ceiling *ratelimit.Limiter, traffic *Traffic, leaseEnds time.Time) *Session {
	now := time.Now()
	return &Session{
		grant:          grant,
		pingKey:        rand.Text(),
		limit:          limit,
		limiters:       []*ratelimit.Limiter{ratelimit.New(limit), ceiling},
		traffic:        traffic,
		startedAt:      now,
		leaseEnds:      leaseEnds,
		deadline:       leaseEnds.Add(-leaseMargin),
		buckets:        make([]atomic.Int64, (measure.TotalDuration(grant.Stages)+measure.BucketWidth-1)/measure.BucketWidth),
		slots:          make(chan struct{}, measure.MaxConnections(grant.Stages)),
		done:           make(chan struct{}),
		open:           make(map[*Transfer]struct{}),
		lastRequestAt:  now,
		lastTransferAt: now,
		parallel:       newParallelism(grant.Stages),
	}
}

// ChunkBytes is small enough for every connection to get a turn in one chunkRound at the speed limit. Each connection can
// be a chunk ahead of the limiter, so large chunks on many connections would let a stage read above it.
func (s *Session) ChunkBytes() int {
	perConnection := float64(s.limit) / 8 * chunkRound.Seconds() / float64(cap(s.slots))
	return int(min(max(perConnection, minChunkBytes), MaxChunkBytes))
}

func (s *Session) Touch() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ended {
		return ErrNotRunning
	}
	s.lastRequestAt = time.Now()
	return nil
}

func (s *Session) lease() (Lease, error) {
	if err := s.Touch(); err != nil {
		return Lease{}, err
	}
	return Lease{Remaining: time.Until(s.leaseEnds), PingKey: s.pingKey}, nil
}

type Transfer struct {
	session     *Session
	setDeadline func(time.Time) error
}

// setDeadline has to make a blocked read or write give up at the given time: it is how a test cuts
// off a client that has stopped responding.
func (s *Session) Begin(ctx context.Context, setDeadline func(time.Time) error) (*Transfer, error) {
	if err := s.takeSlot(ctx); err != nil {
		return nil, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ended {
		<-s.slots
		return nil, ErrNotRunning
	}
	if err := setDeadline(s.deadline); err != nil {
		<-s.slots
		return nil, err
	}

	t := &Transfer{session: s, setDeadline: setDeadline}
	now := time.Now()
	s.transfers.Add(1)
	s.open[t] = struct{}{}
	s.lastRequestAt = now
	s.parallel.change(s.elapsed(now), 1)
	return t, nil
}

func (s *Session) takeSlot(ctx context.Context) error {
	select {
	case s.slots <- struct{}{}:
		return nil
	default:
	}

	patience := time.NewTimer(slotPatience)
	defer patience.Stop()
	select {
	case s.slots <- struct{}{}:
		return nil
	case <-patience.C:
		return ErrTooManyRequests
	case <-s.done:
		return ErrNotRunning
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (t *Transfer) Close() {
	s := t.session
	s.mu.Lock()
	now := time.Now()
	delete(s.open, t)
	if !s.ended {
		s.lastRequestAt = now
		s.lastTransferAt = now
		s.parallel.change(s.elapsed(now), -1)
	}
	s.mu.Unlock()
	<-s.slots
	s.transfers.Done()
}

// A download starts the clock before its first write, which on a slow line returns long after the client got the first
// byte.
func (t *Transfer) StartClock() {
	t.session.firstByteAt.CompareAndSwap(0, int64(time.Since(t.session.startedAt)))
}

func (t *Transfer) Count(n int) {
	s := t.session
	t.StartClock()
	if bucket := s.elapsed(time.Now()) / measure.BucketWidth; int(bucket) < len(s.buckets) {
		s.buckets[bucket].Add(int64(n))
	}
	s.moved.Add(int64(n))
	s.traffic.total.Add(int64(n))
}

func (t *Transfer) Pace(ctx context.Context, n int) error {
	var wait time.Duration
	for _, limiter := range t.session.limiters {
		wait = max(wait, limiter.Reserve(n))
	}
	if wait < shortestWait {
		return nil
	}
	return t.Wait(ctx, wait)
}

// Refund makes room for the next test, which shares the ceiling: a cut-off download has paid for a chunk per connection.
func (t *Transfer) Refund(n int) {
	for _, limiter := range t.session.limiters {
		limiter.Refund(n)
	}
}

func (t *Transfer) Wait(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-t.session.done:
		return ErrNotRunning
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (t *Transfer) Ended() bool {
	select {
	case <-t.session.done:
		return true
	default:
		return !time.Now().Before(t.session.deadline)
	}
}

func (s *Session) elapsed(at time.Time) time.Duration {
	first := s.firstByteAt.Load()
	if first == 0 {
		return 0
	}
	return max(0, at.Sub(s.startedAt)-time.Duration(first))
}

// Whoever gets true, and nobody else, reports how the test went.
func (s *Session) end() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.endLocked(time.Now())
}

func (s *Session) endLocked(now time.Time) bool {
	if s.ended {
		return false
	}
	s.ended = true
	s.endedAt = now
	if len(s.open) > 0 {
		s.lastTransferAt = now
	}
	s.parallel.settle(s.elapsed(now))
	close(s.done)
	for t := range s.open {
		if err := t.setDeadline(now); err != nil {
			log.Error().Err(err).Str("speed_test", s.grant.Test).Msg("failed to cut off a transfer")
		}
	}
	return true
}

func (s *Session) endIfOverdue(now time.Time) (Outcome, time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()

	idleAt := s.lastRequestAt.Add(idleLimit)
	if len(s.open) > 0 {
		idleAt = now.Add(idleLimit)
	}

	switch {
	case !now.Before(s.deadline):
		if s.endLocked(now) {
			return OutcomeDeadline, 0
		}
	case !now.Before(idleAt):
		if s.endLocked(now) {
			return OutcomeIdle, 0
		}
	}
	return "", min(s.deadline.Sub(now), idleAt.Sub(now))
}

// waitForTransfers makes the byte counts final: a write that is cut off only then says how much of it was sent.
func (s *Session) waitForTransfers() {
	unwound := make(chan struct{})
	go func() {
		s.transfers.Wait()
		close(unwound)
	}()

	select {
	case <-unwound:
	case <-time.After(unwindLimit):
		log.Error().Str("speed_test", s.grant.Test).Msg("transfers still open after being cut off")
	}
}

func (s *Session) result(report Report) (yuccaapi.Result, error) {
	run := measure.Run{Stages: s.grant.Stages, MaxBitsPerSecond: s.limit, Opened: s.parallel.most}

	if s.grant.Direction == measure.Upload {
		run.Buckets = make([]int64, len(s.buckets))
		for i := range s.buckets {
			run.Buckets[i] = s.buckets[i].Load()
		}
		run.Covered = s.elapsed(s.lastTransferAt)
	} else {
		if !addsUpWithin(report.ReceivedBytes, s.moved.Load()) {
			return yuccaapi.Result{}, ErrTooManyReceived
		}
		run.Opened = mostOf(s.grant.Stages, s.parallel.most, report.OpenedConnections)
		run.Buckets = report.ReceivedBytes
		run.Covered = min(time.Duration(len(report.ReceivedBytes))*measure.BucketWidth, s.elapsed(s.endedAt)+measure.BucketWidth)
	}

	stages := run.Results()
	if len(stages) == 0 {
		return yuccaapi.Result{}, ErrNothingMeasured
	}
	return yuccaapi.Result{
		RTTMs:            report.RTTMs,
		JitterMs:         report.JitterMs,
		LoadedRTTMs:      report.LoadedRTTMs,
		MaxBitsPerSecond: s.limit,
		Stages:           stages,
	}, nil
}

// mostOf is for downloads. The proxy in front takes in a piece faster than a slow client does, so requests end here while
// the client is still receiving them, and only the client can tell how many it had open.
func mostOf(stages []measure.Stage, seen, reported []int) []int {
	most := slices.Clone(seen)
	for i := range min(len(most), len(reported)) {
		most[i] = min(max(most[i], reported[i]), stages[i].Connections)
	}
	return most
}

func addsUpWithin(counts []int64, limit int64) bool {
	left := limit
	for _, count := range counts {
		if count > left {
			return false
		}
		left -= count
	}
	return true
}

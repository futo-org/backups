package session

import (
	"context"
	"errors"
	"sync"
	"time"

	"speed-test/internal/auth"
	"speed-test/internal/measure"
	"speed-test/internal/ratelimit"
	"speed-test/internal/yuccaapi"

	"github.com/rs/zerolog/log"
)

var ErrDraining = errors.New("the service is shutting down")

type API interface {
	Start(ctx context.Context, test string, direction measure.Direction) (leaseEnds time.Time, err error)
	Finish(ctx context.Context, test string, direction measure.Direction, result *yuccaapi.Result) error
}

type key struct {
	test      string
	direction measure.Direction
}

func keyOf(grant auth.Grant) key { return key{grant.Test, grant.Direction} }

// entry exists from before yucca-api is asked until it knows the outcome. The registry's lock guards the session, which is
// nil until yucca-api agrees to the start; started is closed once it has answered.
type entry struct {
	started chan struct{}
	session *Session
	err     error
}

type Registry struct {
	api       API
	limit     int64
	ceilings  map[measure.Direction]*ratelimit.Limiter
	traffic   map[measure.Direction]*Traffic
	onOutcome func(measure.Direction, Outcome)

	mu         sync.Mutex
	draining   bool
	closed     bool
	entries    map[key]*entry
	unreported sync.WaitGroup
}

func NewRegistry(api API, maxBitsPerSecond int64, onOutcome func(measure.Direction, Outcome)) *Registry {
	r := &Registry{
		api:       api,
		limit:     maxBitsPerSecond,
		ceilings:  map[measure.Direction]*ratelimit.Limiter{},
		traffic:   map[measure.Direction]*Traffic{},
		onOutcome: onOutcome,
		entries:   map[key]*entry{},
	}
	for _, direction := range measure.Directions {
		r.ceilings[direction] = ratelimit.New(maxBitsPerSecond)
		r.traffic[direction] = &Traffic{}
	}
	return r
}

func (r *Registry) Traffic(direction measure.Direction) *Traffic { return r.traffic[direction] }

func (r *Registry) MeterTraffic(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()

	last := time.Now()
	totals := map[measure.Direction]int64{}
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			for direction, traffic := range r.traffic {
				totals[direction] = traffic.sample(totals[direction], now.Sub(last))
			}
			last = now
		}
	}
}

func (r *Registry) Running(direction measure.Direction) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	running := 0
	for k := range r.entries {
		if k.direction == direction {
			running++
		}
	}
	return running
}

func (r *Registry) Idle() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.entries) == 0
}

// Start opens a test for as long as yucca-api leases it the slot. Repeating it while the test runs returns what is left of
// the lease, because the first answer may have been lost.
func (r *Registry) Start(ctx context.Context, grant auth.Grant) (Lease, error) {
	e, isNew, err := r.reserve(grant)
	if err != nil {
		return Lease{}, err
	}
	if !isNew {
		<-e.started
		if e.err != nil {
			return Lease{}, e.err
		}
		return e.session.lease()
	}
	defer close(e.started)

	leaseEnds, err := r.api.Start(context.WithoutCancel(ctx), grant.Test, grant.Direction)
	if err != nil {
		e.err = err
		r.forget(grant)
		return Lease{}, err
	}

	limit := min(grant.MaxBitsPerSecond, r.limit)
	s := newSession(grant, limit, r.ceilings[grant.Direction], r.traffic[grant.Direction], leaseEnds)
	if !r.open(e, s) {
		e.err = ErrDraining
		s.end()
		_ = r.settle(s, nil, OutcomeShutdown)
		return Lease{}, ErrDraining
	}
	left, err := s.lease()
	go r.watch(s)
	return left, err
}

func (r *Registry) open(e *entry, s *Session) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return false
	}
	e.session = s
	return true
}

func (r *Registry) reserve(grant auth.Grant) (e *entry, isNew bool, err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if e, ok := r.entries[keyOf(grant)]; ok {
		return e, false, nil
	}
	if r.draining {
		return nil, false, ErrDraining
	}
	e = &entry{started: make(chan struct{})}
	r.entries[keyOf(grant)] = e
	r.unreported.Add(1)
	return e, true, nil
}

func (r *Registry) forget(grant auth.Grant) {
	r.mu.Lock()
	delete(r.entries, keyOf(grant))
	r.mu.Unlock()
	r.unreported.Done()
}

func (r *Registry) Get(grant auth.Grant) (*Session, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	e, ok := r.entries[keyOf(grant)]
	if !ok || e.session == nil {
		return nil, ErrNotRunning
	}
	return e.session, nil
}

func (r *Registry) Ping(pingKey string) error {
	s := r.byPingKey(pingKey)
	if s == nil {
		return ErrNotRunning
	}
	return s.Touch()
}

func (r *Registry) byPingKey(pingKey string) *Session {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, e := range r.entries {
		if e.session != nil && e.session.pingKey == pingKey {
			return e.session
		}
	}
	return nil
}

func (r *Registry) watch(s *Session) {
	for {
		outcome, wait := s.endIfOverdue(time.Now())
		if outcome != "" {
			_ = r.settle(s, nil, outcome)
			return
		}

		timer := time.NewTimer(wait)
		select {
		case <-s.done:
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (r *Registry) Finish(grant auth.Grant, report Report) (yuccaapi.Result, error) {
	s, err := r.Get(grant)
	if err != nil {
		return yuccaapi.Result{}, err
	}
	if !s.end() {
		return yuccaapi.Result{}, ErrNotRunning
	}
	s.waitForTransfers()

	result, err := s.result(report)
	if err != nil {
		_ = r.settle(s, nil, OutcomeRejected)
		return yuccaapi.Result{}, err
	}
	return result, r.settle(s, &result, OutcomeCompleted)
}

// settle must be called once, by whoever ended the session. It does not follow the client's request: the client may be
// gone, and yucca-api still has to hear the outcome.
func (r *Registry) settle(s *Session, result *yuccaapi.Result, outcome Outcome) error {
	defer r.forget(s.grant)
	s.waitForTransfers()

	err := r.api.Finish(context.Background(), s.grant.Test, s.grant.Direction, result)
	event := log.Info()
	if err != nil {
		event = log.Error().Err(err).Str("unreported_outcome", string(outcome))
		outcome = OutcomeUnreported
	}
	event.
		Str("user", s.grant.User).
		Str("speed_test", s.grant.Test).
		Str("direction", string(s.grant.Direction)).
		Str("outcome", string(outcome)).
		Int64("bytes", s.moved.Load()).
		Dur("duration", time.Since(s.startedAt)).
		Msg("speed test ended")
	r.onOutcome(s.grant.Direction, outcome)
	return err
}

func (r *Registry) BeginDrain() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.draining = true
}

func (r *Registry) Drain(ctx context.Context) {
	r.BeginDrain()

	allReported := make(chan struct{})
	go func() {
		r.unreported.Wait()
		close(allReported)
	}()

	select {
	case <-allReported:
		return
	case <-ctx.Done():
	}

	for _, s := range r.close() {
		if s.end() {
			go func() { _ = r.settle(s, nil, OutcomeShutdown) }()
		}
	}
	<-allReported
}

func (r *Registry) close() []*Session {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	sessions := []*Session{}
	for _, e := range r.entries {
		if e.session != nil {
			sessions = append(sessions, e.session)
		}
	}
	return sessions
}

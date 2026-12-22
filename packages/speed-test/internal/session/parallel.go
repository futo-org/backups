package session

import (
	"time"

	"speed-test/internal/measure"
)

// The client opens the next stage's connections on its own clock, which can run slightly ahead of this one. Requests that
// arrive this close to the end of a stage are not counted in it.
const stageLead = 250 * time.Millisecond

// parallelism tracks the most requests open at once in each stage. A slow request can outlast several stages, so a stage
// counts what was already open when it began.
type parallelism struct {
	stages  []measure.Stage
	most    []int
	current int
	since   time.Duration
}

func newParallelism(stages []measure.Stage) parallelism {
	return parallelism{stages: stages, most: make([]int, len(stages))}
}

func (p *parallelism) change(at time.Duration, by int) {
	p.settle(at)
	p.current += by
}

func (p *parallelism) settle(until time.Duration) {
	var start time.Duration
	for i, stage := range p.stages {
		end := start + stage.Duration()
		if p.since < end-min(stageLead, stage.Duration()/2) && until > start {
			p.most[i] = max(p.most[i], p.current)
		}
		start = end
	}
	p.since = until
}

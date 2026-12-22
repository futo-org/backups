package speedtest

import "sync"

type peak struct {
	mu      sync.Mutex
	current int
	most    int
}

func (p *peak) enter() (leave func()) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.current++
	p.most = max(p.most, p.current)
	return func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		p.current--
	}
}

func (p *peak) take() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	most := p.most
	p.most = p.current
	return most
}

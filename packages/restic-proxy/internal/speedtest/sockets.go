package speedtest

import (
	"context"
	"errors"
	"io"
	"net"
	"sync"
	"sync/atomic"
)

type sockets struct {
	dial func(ctx context.Context, network, address string) (net.Conn, error)

	mu     sync.Mutex
	opened []*socket
}

type socket struct {
	net.Conn
	tcp     *net.TCPConn
	owner   *sockets
	written atomic.Int64
	failed  atomic.Bool
	closed  bool
	queued  int64
}

func (s *socket) Read(data []byte) (int, error) {
	count, err := s.Conn.Read(data)
	if err != nil && !errors.Is(err, io.EOF) {
		s.failed.Store(true)
	}
	return count, err
}

func (s *socket) Write(data []byte) (int, error) {
	// Added first, because data that is still waiting for room in the send buffer counts as queued too.
	s.written.Add(int64(len(data)))
	count, err := s.Conn.Write(data)
	s.written.Add(int64(count - len(data)))
	if err != nil {
		s.failed.Store(true)
	}
	return count, err
}

func (s *socket) Close() error {
	s.owner.mu.Lock()
	s.queuedBytes()
	s.closed = true
	s.owner.mu.Unlock()
	return s.Conn.Close()
}

// What was still queued when the socket closed never arrives, so it stays queued for good.
func (s *socket) queuedBytes() int64 {
	if s.closed {
		return s.queued
	}

	queued, err := s.sendQueue()
	if err != nil {
		return s.queued
	}
	if s.failed.Load() {
		// Some systems empty the queue of a connection that was reset.
		queued = max(queued, s.queued)
	}
	s.queued = queued
	return queued
}

func (s *socket) sendQueue() (int64, error) {
	raw, err := s.tcp.SyscallConn()
	if err != nil {
		return 0, err
	}

	var queued int64
	var queueErr error
	err = raw.Control(func(handle uintptr) { queued, queueErr = sendQueueBytes(handle, s.written.Load()) })
	return queued, errors.Join(err, queueErr)
}

func (s *sockets) open(ctx context.Context, network, address string) (net.Conn, error) {
	conn, err := s.dial(ctx, network, address)
	tcp, ok := conn.(*net.TCPConn)
	if !ok {
		return conn, err
	}

	// Otherwise the kernel keeps sending buffered data after a cancel, which holds up the finish call on a slow line.
	_ = tcp.SetLinger(0)

	opened := &socket{Conn: tcp, tcp: tcp, owner: s}
	s.mu.Lock()
	s.opened = append(s.opened, opened)
	s.mu.Unlock()
	return opened, err
}

func (s *sockets) queuedBytes() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()

	total := int64(0)
	for _, opened := range s.opened {
		total += opened.queuedBytes()
	}

	return total
}

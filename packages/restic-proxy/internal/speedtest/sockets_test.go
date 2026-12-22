package speedtest

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"restic-proxy/internal/client"
)

const smallBuffer = 256 << 10

type smallBufferListener struct{ net.Listener }

func (l smallBufferListener) Accept() (net.Conn, error) {
	conn, err := l.Listener.Accept()
	if tcp, ok := conn.(*net.TCPConn); ok {
		_ = tcp.SetReadBuffer(smallBuffer)
	}
	return conn, err
}

func TestSockets_WhatNeverLeftStaysQueued(t *testing.T) {
	endings := map[string]func(t *testing.T, ours, theirs net.Conn){
		"closed here": func(t *testing.T, ours, _ net.Conn) {},
		"reset by the other side": func(t *testing.T, ours, theirs net.Conn) {
			_ = theirs.(*net.TCPConn).SetLinger(0)
			_ = theirs.Close()
			if _, err := ours.Read(make([]byte, 1)); err == nil {
				t.Fatal("expected the reset to fail the read")
			}
		},
	}

	for name, end := range endings {
		t.Run(name, func(t *testing.T) {
			plain, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer plain.Close()

			sockets := &sockets{dial: (&net.Dialer{}).DialContext}
			ours, err := sockets.open(t.Context(), "tcp", plain.Addr().String())
			if err != nil {
				t.Fatal(err)
			}
			theirs, err := smallBufferListener{plain}.Accept()
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = theirs.Close() }()

			if _, err := ours.Write(make([]byte, 1<<20)); err != nil {
				t.Fatal(err)
			}
			time.Sleep(50 * time.Millisecond)
			queued := sockets.queuedBytes()
			if queued < 128<<10 {
				t.Fatalf("expected most of the data to wait in the send queue, got %d bytes", queued)
			}

			end(t, ours, theirs)
			_ = ours.Close()

			if after := sockets.queuedBytes(); after != queued {
				t.Fatalf("queued %d bytes before the connection ended and %d after", queued, after)
			}
		})
	}
}

func TestTransfer_ADroppedUploadDoesNotCountAsDelivered(t *testing.T) {
	var received, requests atomic.Int64
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if requests.Add(1) > 1 {
			count, _ := io.Copy(io.Discard, r.Body)
			received.Add(count)
			w.WriteHeader(http.StatusNoContent)
			return
		}

		count, _ := io.CopyN(io.Discard, r.Body, 1<<20)
		received.Add(count)
		time.Sleep(200 * time.Millisecond)
		conn, _, _ := http.NewResponseController(w).Hijack()
		_ = conn.(*net.TCPConn).SetLinger(0)
		_ = conn.Close()
	}))
	server.Listener = smallBufferListener{server.Listener}
	server.Start()
	defer server.Close()

	run := client.SpeedTestRun{Url: server.URL, Stages: []client.SpeedTestStage{{Connections: 1, DurationMs: 1000}}}
	transfer := newTransfer(newService(run, nil), client.SpeedTestUpload, run)
	send := transfer.pieceSender()
	if err := send(t.Context()); err == nil {
		t.Fatal("expected the dropped connection to fail the first upload")
	}
	if err := send(t.Context()); err != nil {
		t.Fatal(err)
	}

	if extra := transfer.deliveredBytes() - received.Load(); extra > 1<<20 {
		t.Fatalf("counted %d bytes that never arrived", extra)
	}
}

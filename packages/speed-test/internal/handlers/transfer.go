package handlers

import (
	"context"
	cryptorand "crypto/rand"
	"errors"
	"io"
	"math/rand/v2"
	"net/http"
	"strconv"
	"sync"
	"time"

	"speed-test/internal/auth"
	"speed-test/internal/httputil"
	"speed-test/internal/session"
)

const (
	maxPieceBytes = 16 << 20
	refusalGrace  = time.Second
)

// Twice a piece, so no piece contains the same bytes twice and nothing on the way can compress it.
var random = incompressible(2 * maxPieceBytes)

func incompressible(size int) []byte {
	var seed [32]byte
	_, _ = cryptorand.Read(seed[:])
	bytes := make([]byte, size)
	_, _ = rand.NewChaCha8(seed).Read(bytes)
	return bytes
}

var uploadBuffers = sync.Pool{New: func() any { return new([session.MaxChunkBytes]byte) }}

func (s *Server) postUpload(w http.ResponseWriter, r *http.Request) {
	if r.ContentLength > maxPieceBytes {
		httputil.WriteError(w, r, http.StatusRequestEntityTooLarge, "Upload too large")
		return
	}

	control := http.NewResponseController(w)
	test, transfer, err := s.beginTransfer(r, func(at time.Time) error {
		return errors.Join(control.SetReadDeadline(at), control.SetWriteDeadline(at.Add(refusalGrace)))
	})
	if err != nil {
		writeTestError(w, r, err)
		return
	}
	defer transfer.Close()

	err = receive(r.Context(), transfer, http.MaxBytesReader(w, r.Body, maxPieceBytes), test.ChunkBytes())
	if err == nil {
		err = transfer.Wait(r.Context(), s.UploadReplyDelay)
	}
	if err != nil {
		refuseTransfer(w, r, transfer, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func receive(ctx context.Context, transfer *session.Transfer, body io.Reader, chunkBytes int) error {
	buffer := uploadBuffers.Get().(*[session.MaxChunkBytes]byte)
	defer uploadBuffers.Put(buffer)

	for {
		n, err := body.Read(buffer[:chunkBytes])
		if n > 0 {
			transfer.Count(n)
			if err := transfer.Pace(ctx, n); err != nil {
				return err
			}
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

func (s *Server) getDownload(w http.ResponseWriter, r *http.Request) {
	size, err := strconv.Atoi(r.URL.Query().Get("bytes"))
	if err != nil || size < 1 || size > maxPieceBytes {
		httputil.WriteError(w, r, http.StatusBadRequest, "bytes must be a number from 1 to "+strconv.Itoa(maxPieceBytes))
		return
	}

	control := http.NewResponseController(w)
	test, transfer, err := s.beginTransfer(r, func(at time.Time) error {
		return errors.Join(control.SetReadDeadline(at), control.SetWriteDeadline(at))
	})
	if err != nil {
		writeTestError(w, r, err)
		return
	}
	defer transfer.Close()

	if err := transfer.Wait(r.Context(), s.DownloadFirstByteDelay); err != nil {
		_ = control.SetWriteDeadline(time.Now().Add(refusalGrace))
		refuseTransfer(w, r, transfer, err)
		return
	}

	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.Itoa(size))
	w.Header().Set("Cache-Control", "no-store, no-transform")
	keepUnsent := discardUnsent(r)
	if err := send(r.Context(), transfer, w, size, test.ChunkBytes()); err != nil {
		return
	}
	if err := flush(w); err != nil {
		return
	}
	keepUnsent()
}

// flush goes past the access log's wrapper, whose own Flush hides the error.
func flush(w http.ResponseWriter) error {
	for {
		wrapper, ok := w.(interface{ Unwrap() http.ResponseWriter })
		if !ok {
			return http.NewResponseController(w).Flush()
		}
		w = wrapper.Unwrap()
	}
}

func send(ctx context.Context, transfer *session.Transfer, w io.Writer, size, chunkBytes int) error {
	offset := rand.IntN(len(random))
	for size > 0 {
		chunk := random[offset:min(offset+min(chunkBytes, size), len(random))]
		if err := transfer.Pace(ctx, len(chunk)); err != nil {
			transfer.Refund(len(chunk))
			return err
		}
		transfer.StartClock()
		n, err := w.Write(chunk)
		if n > 0 {
			transfer.Count(n)
		}
		if err != nil {
			transfer.Refund(len(chunk) - n)
			return err
		}
		size -= n
		offset = (offset + n) % len(random)
	}
	return nil
}

type lingerer interface{ SetLinger(seconds int) error }

// discardUnsent makes closing the connection reset it. Otherwise the kernel
// goes on sending what it has buffered, several megabytes on a slow line, after
// the test is over. It has to be set before the write fails, because net/http
// closes the connection as soon as one does.
func discardUnsent(r *http.Request) (undo func()) {
	conn, ok := r.Context().Value(connKey{}).(lingerer)
	if !ok {
		return func() {}
	}
	_ = conn.SetLinger(0)
	return func() { _ = conn.SetLinger(-1) }
}

func (s *Server) beginTransfer(r *http.Request, setDeadline func(time.Time) error) (*session.Session, *session.Transfer, error) {
	test, err := s.Tests.Get(auth.FromContext(r.Context()))
	if err != nil {
		return nil, nil, err
	}
	transfer, err := test.Begin(r.Context(), setDeadline)
	return test, transfer, err
}

func refuseTransfer(w http.ResponseWriter, r *http.Request, transfer *session.Transfer, err error) {
	w.Header().Set("Connection", "close")
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		httputil.WriteError(w, r, http.StatusRequestEntityTooLarge, "Upload too large")
	case transfer.Ended():
		writeTestError(w, r, session.ErrNotRunning)
	default:
		httputil.WriteError(w, r, http.StatusBadRequest, "The transfer was cut short")
	}
}

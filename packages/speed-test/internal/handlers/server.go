package handlers

import (
	"context"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"speed-test/internal/auth"
	"speed-test/internal/measure"
	"speed-test/internal/session"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/rs/zerolog"
	"github.com/rs/zerolog/hlog"
	"github.com/rs/zerolog/log"
)

type Server struct {
	JWTKeys                auth.Keys
	Tests                  *session.Registry
	UploadReplyDelay       time.Duration
	DownloadFirstByteDelay time.Duration

	draining atomic.Bool
}

const readyPath = "/readyz"

// BeginDrain refuses new tests. The running ones still need requests routed
// here and there is no other replica to take them, so readiness only fails once
// they are done.
func (s *Server) BeginDrain() {
	s.Tests.BeginDrain()
	s.draining.Store(true)
}

type connKey struct{}

// HTTPServer's timeouts are for everything but transfers, which set their own
// deadline from the test's lease. net/http applies WriteTimeout afresh to every
// request, so a transfer's deadline can't leak into the next one on its
// connection.
func (s *Server) HTTPServer(addr string) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       2 * time.Minute,
		WriteTimeout:      2 * time.Minute,
		IdleTimeout:       2 * time.Minute,
		ConnContext: func(ctx context.Context, conn net.Conn) context.Context {
			return context.WithValue(ctx, connKey{}, conn)
		},
	}
}

func (s *Server) Handler() http.Handler {
	r := chi.NewRouter()
	r.Use(hlog.NewHandler(log.Logger))
	r.Use(hlog.RequestIDHandler("request_id", "X-Request-Id"))
	r.Use(hlog.RemoteAddrHandler("remote_ip"))
	r.Use(hlog.UserAgentHandler("user_agent"))
	r.Use(hlog.CustomHeaderHandler("sdk_version", "X-Sdk-Version"))
	r.Use(hlog.CustomHeaderHandler("host_app", "X-Host-App"))
	r.Use(hlog.CustomHeaderHandler("host_version", "X-Host-Version"))
	r.Use(hlog.AccessHandler(logAccess))
	r.Use(chimw.Recoverer)

	r.Route("/v1", func(r chi.Router) {
		r.Get("/ping", s.getPing)
		r.Group(func(r chi.Router) {
			r.Use(auth.Middleware(s.JWTKeys))
			r.Use(authLogContext)
			r.Post("/start", s.postStart)
			r.Post("/finish", s.postFinish)
			r.With(auth.RequireDirection(measure.Upload)).Post("/upload", s.postUpload)
			r.With(auth.RequireDirection(measure.Download)).Get("/download", s.getDownload)
		})
	})

	return s.withReadiness(r)
}

func (s *Server) withReadiness(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != readyPath {
			next.ServeHTTP(w, r)
			return
		}
		if s.draining.Load() && s.Tests.Idle() {
			http.Error(w, "draining", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
}

// A fast test makes about 75 requests a second, so only what starts and ends it is logged by default.
func logAccess(r *http.Request, status, size int, duration time.Duration) {
	route := chi.RouteContext(r.Context()).RoutePattern()
	if route == "" {
		route = r.URL.Path
	}
	level := zerolog.InfoLevel
	if r.Method == http.MethodGet || strings.HasSuffix(route, "/upload") {
		level = zerolog.DebugLevel
	}
	hlog.FromRequest(r).WithLevel(level).
		Int("status", status).
		Int("size", size).
		Dur("duration", duration).
		Str("method", r.Method).
		Str("path", r.URL.Path).
		Msgf("%s %s (%d)", r.Method, route, status)
}

func authLogContext(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		grant := auth.FromContext(r.Context())
		hlog.FromRequest(r).UpdateContext(func(c zerolog.Context) zerolog.Context {
			return c.Str("user", grant.User).Str("speed_test", grant.Test).Str("direction", string(grant.Direction))
		})
		next.ServeHTTP(w, r)
	})
}

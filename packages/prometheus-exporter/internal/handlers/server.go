package handlers

import (
	"context"
	"errors"
	"net/http"
	"sync/atomic"
	"time"

	"prometheus-exporter/internal/auth"
	"prometheus-exporter/internal/exposition"
	"prometheus-exporter/internal/httputil"
	"prometheus-exporter/internal/metrics"
	"prometheus-exporter/internal/store"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/rs/zerolog"
	"github.com/rs/zerolog/hlog"
	"github.com/rs/zerolog/log"
)

const (
	ScrapePath = "/api/metrics/prometheus"
	readyPath  = "/readyz"
)

type Authenticator interface {
	Authenticate(ctx context.Context, secret string, ip *string) (string, error)
}

type Data interface {
	Repositories(ctx context.Context, userID string) ([]store.Repository, error)
	Connections(ctx context.Context, userID string) ([]store.Connection, error)
}

type Server struct {
	Auth          Authenticator
	Data          Data
	Statuses      []string
	ScrapeTimeout time.Duration

	draining atomic.Bool
}

// BeginDrain fails readiness while still serving, so the gateway moves new
// scrapes to another replica before the listener closes.
func (s *Server) BeginDrain() { s.draining.Store(true) }

func (s *Server) Handler() http.Handler {
	r := chi.NewRouter()
	r.Use(hlog.NewHandler(log.Logger))
	r.Use(hlog.RequestIDHandler("request_id", "X-Request-Id"))
	r.Use(hlog.RemoteAddrHandler("remote_ip"))
	r.Use(hlog.UserAgentHandler("user_agent"))
	r.Use(hlog.AccessHandler(func(r *http.Request, status, size int, duration time.Duration) {
		route := chi.RouteContext(r.Context()).RoutePattern()
		if route == "" {
			route = r.URL.Path
		}
		hlog.FromRequest(r).Info().
			Int("status", status).
			Int("size", size).
			Dur("duration", duration).
			Str("method", r.Method).
			Str("path", r.URL.Path).
			Msgf("%s %s (%d)", r.Method, route, status)
	}))
	r.Use(chimw.Recoverer)
	r.Use(chimw.Compress(5, "text/plain"))

	r.Get(ScrapePath, s.scrape)

	return s.withReadiness(r)
}

func (s *Server) withReadiness(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != readyPath {
			next.ServeHTTP(w, r)
			return
		}
		if s.draining.Load() {
			http.Error(w, "draining", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
}

func (s *Server) scrape(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), s.ScrapeTimeout)
	defer cancel()
	userID, err := s.Auth.Authenticate(ctx, auth.BearerToken(r.Header.Get("Authorization")), auth.ClientIP(r))
	if err != nil {
		writeAuthError(w, r, err)
		return
	}
	hlog.FromRequest(r).UpdateContext(func(c zerolog.Context) zerolog.Context {
		return c.Str("customerId", userID)
	})

	repositories, err := s.Data.Repositories(ctx, userID)
	if err != nil {
		writeServerError(w, r, err)
		return
	}
	connections, err := s.Data.Connections(ctx, userID)
	if err != nil {
		writeServerError(w, r, err)
		return
	}

	w.Header().Set("Content-Type", exposition.ContentType)
	w.Header().Set("Cache-Control", "no-store")
	if err := exposition.Write(w, metrics.Build(repositories, connections, s.Statuses)); err != nil {
		hlog.FromRequest(r).Warn().Err(err).Msg("failed to write scrape response")
	}
}

func writeAuthError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, auth.ErrMissingScope):
		httputil.WriteError(w, r, http.StatusForbidden, err.Error())
	case errors.Is(err, auth.ErrMissingToken), errors.Is(err, auth.ErrInvalidToken), errors.Is(err, auth.ErrExpiredToken):
		w.Header().Set("WWW-Authenticate", `Bearer realm="futo-backups"`)
		httputil.WriteError(w, r, http.StatusUnauthorized, err.Error())
	default:
		writeServerError(w, r, err)
	}
}

func writeServerError(w http.ResponseWriter, r *http.Request, err error) {
	hlog.FromRequest(r).Error().Err(err).Msg("scrape failed")
	if errors.Is(err, context.DeadlineExceeded) {
		httputil.WriteError(w, r, http.StatusServiceUnavailable, "Scrape timed out")
		return
	}
	httputil.WriteError(w, r, http.StatusInternalServerError, "Internal server error")
}

package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"speed-test/internal/auth"
	"speed-test/internal/httputil"
	"speed-test/internal/measure"
	"speed-test/internal/session"
	"speed-test/internal/yuccaapi"

	"github.com/rs/zerolog/hlog"
)

const maxReportBytes = 64 << 10

type startResponse struct {
	LeaseMs int64  `json:"leaseMs"`
	PingKey string `json:"pingKey"`
}

type finishRequest struct {
	RTTMs             *float64 `json:"rttMs"`
	JitterMs          *float64 `json:"jitterMs"`
	LoadedRTTMs       *float64 `json:"loadedRttMs"`
	ReceivedBytes     []int64  `json:"receivedBytes"`
	OpenedConnections []int    `json:"openedConnections"`
}

type finishResponse struct {
	MaxBitsPerSecond int64                 `json:"maxBitsPerSecond"`
	Stages           []measure.StageResult `json:"stages"`
}

func (s *Server) postStart(w http.ResponseWriter, r *http.Request) {
	lease, err := s.Tests.Start(r.Context(), auth.FromContext(r.Context()))
	if err != nil {
		writeTestError(w, r, err)
		return
	}
	writeJSON(w, r, startResponse{LeaseMs: lease.Remaining.Milliseconds(), PingKey: lease.PingKey})
}

func (s *Server) getPing(w http.ResponseWriter, r *http.Request) {
	pingKey, ok := auth.BearerOf(r)
	if !ok {
		httputil.WriteError(w, r, http.StatusUnauthorized, "Expected Bearer ping key")
		return
	}
	if err := s.Tests.Ping(pingKey); err != nil {
		writeTestError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) postFinish(w http.ResponseWriter, r *http.Request) {
	report, problem := parseReport(http.MaxBytesReader(w, r.Body, maxReportBytes))
	if problem != "" {
		httputil.WriteError(w, r, http.StatusBadRequest, problem)
		return
	}

	result, err := s.Tests.Finish(auth.FromContext(r.Context()), report)
	if err != nil {
		writeTestError(w, r, err)
		return
	}
	writeJSON(w, r, finishResponse{MaxBitsPerSecond: result.MaxBitsPerSecond, Stages: result.Stages})
}

func parseReport(body io.Reader) (session.Report, string) {
	var request finishRequest
	if err := json.NewDecoder(body).Decode(&request); err != nil {
		return session.Report{}, "Body is not a valid report"
	}
	if request.RTTMs != nil && *request.RTTMs < 0 {
		return session.Report{}, "rttMs must be a number >= 0"
	}
	if request.JitterMs != nil && *request.JitterMs < 0 {
		return session.Report{}, "jitterMs must be a number >= 0"
	}
	if request.LoadedRTTMs != nil && *request.LoadedRTTMs < 0 {
		return session.Report{}, "loadedRttMs must be a number >= 0"
	}
	for _, count := range request.ReceivedBytes {
		if count < 0 {
			return session.Report{}, "receivedBytes must be numbers >= 0"
		}
	}
	for _, count := range request.OpenedConnections {
		if count < 0 {
			return session.Report{}, "openedConnections must be numbers >= 0"
		}
	}
	return session.Report(request), ""
}

func writeTestError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, session.ErrNotRunning), errors.Is(err, yuccaapi.ErrNotAllowed), errors.Is(err, yuccaapi.ErrUnknownTest):
		httputil.WriteError(w, r, http.StatusConflict, "No running test for this token")
	case errors.Is(err, session.ErrTooManyRequests):
		httputil.WriteError(w, r, http.StatusTooManyRequests, "Too many parallel requests")
	case errors.Is(err, session.ErrTooManyReceived):
		httputil.WriteError(w, r, http.StatusBadRequest, "receivedBytes adds up to more than was sent")
	case errors.Is(err, session.ErrNothingMeasured):
		httputil.WriteError(w, r, http.StatusBadRequest, "The test stopped before anything could be measured")
	case errors.Is(err, session.ErrDraining):
		httputil.WriteError(w, r, http.StatusServiceUnavailable, "Shutting down, retry later")
	default:
		hlog.FromRequest(r).Error().Err(err).Msg("yucca-api call failed")
		httputil.WriteError(w, r, http.StatusServiceUnavailable, "Speed tests are not available right now")
	}
}

func writeJSON(w http.ResponseWriter, r *http.Request, body any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(body); err != nil {
		hlog.FromRequest(r).Error().Err(err).Msg("failed to write response")
	}
}

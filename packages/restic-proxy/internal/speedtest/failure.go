package speedtest

import (
	"encoding/json/v2"
	"errors"
	"net/http"

	"restic-proxy/internal/client"
)

var ErrCancelled = errors.New("the speed test was cancelled")

type Reason string

const (
	AlreadyQueued Reason = "already_queued"
	Cooldown      Reason = "cooldown"
	QueueFull     Reason = "queue_full"
	NotNeeded     Reason = "not_needed"
	Unavailable   Reason = "unavailable"
	NotAllowed    Reason = "not_allowed"
	Expired       Reason = "expired"
	Network       Reason = "network"
)

type Failure struct {
	Reason            Reason `json:"reason"`
	Message           string `json:"message"`
	RetryAfterSeconds *int   `json:"retryAfterSeconds"`
}

func (failure *Failure) Error() string {
	return string(failure.Reason) + ": " + failure.Message
}

func endedEarly() *Failure {
	return &Failure{Reason: Expired, Message: "The speed test ended before it was complete"}
}

func failureFrom(err error) *Failure {
	if failure, ok := errors.AsType[*Failure](err); ok {
		return failure
	}

	status, ok := errors.AsType[*client.StatusError](err)
	if !ok {
		return &Failure{Reason: Network, Message: "The connection to FUTO Backups was lost"}
	}

	switch status.Code {
	case http.StatusTooManyRequests:
		if refusal, ok := parseRefusal(status.Body); ok {
			return refusal
		}
	case http.StatusUnauthorized, http.StatusForbidden:
		return &Failure{Reason: NotAllowed, Message: "This account cannot run speed tests"}
	case http.StatusConflict:
		return endedEarly()
	}

	return &Failure{Reason: Unavailable, Message: "Speed tests are not available right now"}
}

func parseRefusal(body []byte) (*Failure, bool) {
	var refusal Failure
	if err := json.Unmarshal(body, &refusal); err != nil {
		return nil, false
	}

	switch refusal.Reason {
	case AlreadyQueued, Cooldown, QueueFull, NotNeeded:
		return &refusal, true
	default:
		return nil, false
	}
}

func hasStatus(err error, codes ...int) bool {
	status, ok := errors.AsType[*client.StatusError](err)
	if !ok {
		return false
	}

	for _, code := range codes {
		if status.Code == code {
			return true
		}
	}

	return false
}

func endsTest(err error) bool {
	return hasStatus(err, http.StatusUnauthorized, http.StatusForbidden, http.StatusConflict)
}

func answered(err error) bool {
	_, isStatus := errors.AsType[*client.StatusError](err)
	return err == nil || isStatus
}

func transient(err error) bool {
	status, ok := errors.AsType[*client.StatusError](err)
	return !ok || status.Code >= http.StatusInternalServerError || status.Code == http.StatusTooManyRequests
}

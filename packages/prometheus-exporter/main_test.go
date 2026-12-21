package main

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestRetryUntilDoneWaitsForTheSchema(t *testing.T) {
	attempts := 0
	retries := 0
	got, err := retryUntilDone(context.Background(), time.Millisecond, func(context.Context) ([]string, error) {
		attempts++
		if attempts < 3 {
			return nil, errors.New(`type "backup_status_enum" does not exist`)
		}
		return []string{"complete"}, nil
	}, func(error) { retries++ })

	if err != nil || len(got) != 1 || got[0] != "complete" {
		t.Fatalf("got %v, %v", got, err)
	}
	if attempts != 3 || retries != 2 {
		t.Errorf("attempts %d, retries %d", attempts, retries)
	}
}

func TestRetryUntilDoneGivesUpAtTheDeadline(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	missing := errors.New(`type "backup_status_enum" does not exist`)

	_, err := retryUntilDone(ctx, 5*time.Millisecond, func(context.Context) (int, error) { return 0, missing }, func(error) {})

	if !errors.Is(err, context.DeadlineExceeded) || !errors.Is(err, missing) {
		t.Errorf("got %v, want the deadline and the last error", err)
	}
}

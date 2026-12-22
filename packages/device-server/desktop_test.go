package main

import (
	"context"
	"testing"
)

func TestDesktopPackageTransition(t *testing.T) {
	for _, managed := range []bool{false, true} {
		ctx, stop := context.WithCancel(t.Context())
		defer stop()
		s := &server{desktop: true, managed: managed, active: &job{Action: "backup"}}
		if s.reconcileDesktopLocked(ctx, stop, managed) != "ready" || ctx.Err() != nil {
			t.Fatal("matching service was interrupted")
		}
		if s.reconcileDesktopLocked(ctx, stop, !managed) != "busy" || ctx.Err() != nil {
			t.Fatal("package change interrupted an active backup")
		}
		s.active = nil
		if s.reconcileDesktopLocked(ctx, stop, !managed) != "restart" || ctx.Err() == nil {
			t.Fatal("idle service did not drain")
		}
		if err := s.start(ctx, request{Action: "scan"}, true); err == nil {
			t.Fatal("service started new work during mode switch")
		}
	}
}

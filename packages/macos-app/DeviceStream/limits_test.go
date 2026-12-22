package main

import (
	"runtime"
	"testing"
)

func TestTransferLimits(t *testing.T) {
	for _, tc := range []struct {
		input       string
		connections int
		size        uint
	}{
		{"", min(16, runtime.GOMAXPROCS(0)), 4},
		{"invalid", min(16, runtime.GOMAXPROCS(0)), 4},
		{"-1", min(16, runtime.GOMAXPROCS(0)), 4},
		{"1", 1, 4},
		{"12", 12, 12},
		{"999", 64, 128},
	} {
		t.Setenv("FUTO_UPLOAD_CONNECTIONS", tc.input)
		t.Setenv("FUTO_PACK_SIZE_MIB", tc.input)
		if transferConnections() != tc.connections || transferPackSize() != tc.size<<20 {
			t.Errorf("limits for %q were %d connections, %d bytes", tc.input, transferConnections(), transferPackSize())
		}
	}
}

package ipc

import (
	"encoding/json"
	"net"
	"os"
	"testing"
	"time"

	"restic-proxy/internal/config"
)

func TestReportReady_WithoutFdDoesNothing(t *testing.T) {
	pipe, err := ReportReady(0, Ready{Address: "127.0.0.1:1434", Port: 1434})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if pipe != nil {
		t.Error("expected no pipe without a ready fd")
	}
}

func TestReportReadyFromConfig_WritesAndKeepsThePipeOpen(t *testing.T) {
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatalf("pipe: %v", err)
	}

	defer read.Close()

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}

	defer listener.Close()

	pipe, err := ReportReadyFromConfig(config.Config{ReadyFd: int(write.Fd())}, listener.Addr(), nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if pipe == nil {
		t.Fatal("expected the pipe to be returned")
	}

	defer pipe.Close()

	ready := Ready{}
	if err := json.NewDecoder(read).Decode(&ready); err != nil {
		t.Fatalf("decode: %v", err)
	}

	if ready.Address != listener.Addr().String() {
		t.Errorf("expected address %s, got %s", listener.Addr().String(), ready.Address)
	}
	if ready.Port != listener.Addr().(*net.TCPAddr).Port {
		t.Errorf("expected port %d, got %d", listener.Addr().(*net.TCPAddr).Port, ready.Port)
	}
	if ready.Port == 0 {
		t.Error("expected an ephemeral port to be resolved")
	}
}

func TestReportReadyFromConfig_RejectsNonTcpAddresses(t *testing.T) {
	addr, err := net.ResolveUnixAddr("unix", "/tmp/restic-proxy.sock")
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}

	if _, err := ReportReadyFromConfig(config.Config{ReadyFd: 3}, addr, nil); err == nil {
		t.Error("expected a non-TCP address to be rejected")
	}
}

func TestReadControl_AppliesEveryUpdate(t *testing.T) {
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatalf("pipe: %v", err)
	}

	applied := make(chan Control, 2)
	go ReadControl(read, func(control Control) { applied <- control })

	for _, rate := range []int{1024, 0} {
		message := Control{Type: ControlThrottle, Throttle: &ThrottleControl{BytesPerSec: rate}}
		if err := json.NewEncoder(write).Encode(message); err != nil {
			t.Fatalf("encode: %v", err)
		}

		select {
		case control := <-applied:
			if control.Type != ControlThrottle {
				t.Errorf("expected a throttle control, got %q", control.Type)
			}
			if control.Throttle.BytesPerSec != rate {
				t.Errorf("expected %d bytes per second, got %d", rate, control.Throttle.BytesPerSec)
			}
		case <-time.After(time.Second):
			t.Fatalf("no update applied for %d bytes per second", rate)
		}
	}

	write.Close()
}

func TestReadControl_ReturnsWhenTheParentClosesThePipe(t *testing.T) {
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatalf("pipe: %v", err)
	}

	exited := make(chan struct{})
	go func() {
		ReadControl(read, func(Control) {})
		close(exited)
	}()

	select {
	case <-exited:
		t.Fatal("returned while the parent still held the pipe")
	case <-time.After(50 * time.Millisecond):
	}

	write.Close()

	select {
	case <-exited:
	case <-time.After(time.Second):
		t.Fatal("did not return after the parent closed the pipe")
	}
}

func TestReadControl_DecodesNetworkChangedAndUnknownTypes(t *testing.T) {
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatalf("pipe: %v", err)
	}
	defer write.Close()

	applied := make(chan Control, 2)
	go ReadControl(read, func(control Control) { applied <- control })

	if _, err := write.WriteString(`{"type":"network-changed"}` + "\n" + `{"type":"future","extra":1}` + "\n"); err != nil {
		t.Fatalf("write: %v", err)
	}

	for _, expected := range []ControlType{ControlNetworkChanged, "future"} {
		select {
		case control := <-applied:
			if control.Type != expected {
				t.Errorf("expected %q, got %q", expected, control.Type)
			}
			if control.Throttle != nil {
				t.Errorf("expected no throttle on %q", control.Type)
			}
		case <-time.After(time.Second):
			t.Fatalf("no %q control applied", expected)
		}
	}
}

func TestReportReadyFromConfig_ReportsTheEndpointsListener(t *testing.T) {
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatalf("pipe: %v", err)
	}

	defer read.Close()

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}

	defer listener.Close()

	endpoints, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}

	defer endpoints.Close()

	pipe, err := ReportReadyFromConfig(config.Config{ReadyFd: int(write.Fd())}, listener.Addr(), endpoints.Addr())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	defer pipe.Close()

	ready := Ready{}
	if err := json.NewDecoder(read).Decode(&ready); err != nil {
		t.Fatalf("decode: %v", err)
	}

	if ready.EndpointsAddress != endpoints.Addr().String() {
		t.Errorf("expected endpoints address %s, got %s", endpoints.Addr().String(), ready.EndpointsAddress)
	}
	if ready.EndpointsPort != endpoints.Addr().(*net.TCPAddr).Port {
		t.Errorf("expected endpoints port %d, got %d", endpoints.Addr().(*net.TCPAddr).Port, ready.EndpointsPort)
	}
}

func TestReadControl_DecodesEndpoints(t *testing.T) {
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatalf("pipe: %v", err)
	}

	applied := make(chan Control, 1)
	go ReadControl(read, func(control Control) { applied <- control })

	line := `{"type":"endpoints","endpoints":{"sessionToken":"token","endpoints":[{"name":"laptop","secretHash":"ab","repositoryId":"repo"}]}}` + "\n"
	if _, err := write.WriteString(line); err != nil {
		t.Fatalf("write: %v", err)
	}

	select {
	case control := <-applied:
		if control.Type != ControlEndpoints || control.Endpoints == nil {
			t.Fatalf("expected an endpoints control, got %+v", control)
		}
		if control.Endpoints.SessionToken != "token" || len(control.Endpoints.Endpoints) != 1 {
			t.Fatalf("unexpected endpoints control: %+v", control.Endpoints)
		}
		if got := control.Endpoints.Endpoints[0]; got != (Endpoint{Name: "laptop", SecretHash: "ab", RepositoryId: "repo"}) {
			t.Errorf("unexpected endpoint: %+v", got)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for the endpoints control")
	}

	write.Close()
}

package ipc

import (
	"encoding/json"
	"fmt"
	"net"
	"os"

	"restic-proxy/internal/config"
)

type ControlType string

const (
	ControlThrottle       ControlType = "throttle"
	ControlNetworkChanged ControlType = "network-changed"
	ControlEndpoints      ControlType = "endpoints"
)

type Control struct {
	Type      ControlType       `json:"type"`
	Throttle  *ThrottleControl  `json:"throttle,omitempty"`
	Endpoints *EndpointsControl `json:"endpoints,omitempty"`
}

type ThrottleControl struct {
	BytesPerSec int    `json:"bytesPerSec"`
	QuietHours  string `json:"quietHours"`
}

type EndpointsControl struct {
	SessionToken string     `json:"sessionToken"`
	Endpoints    []Endpoint `json:"endpoints"`
}

type Endpoint struct {
	Name         string `json:"name"`
	SecretHash   string `json:"secretHash"`
	RepositoryId string `json:"repositoryId"`
}

type Ready struct {
	Address string `json:"address"`
	Port    int    `json:"port"`

	EndpointsAddress string `json:"endpointsAddress,omitempty"`
	EndpointsPort    int    `json:"endpointsPort,omitempty"`
}

func ReportReady(fd int, ready Ready) (*os.File, error) {
	if fd == 0 {
		return nil, nil
	}

	pipe := os.NewFile(uintptr(fd), "ready")
	if pipe == nil {
		return nil, fmt.Errorf("ready fd %d is not open", fd)
	}

	if err := json.NewEncoder(pipe).Encode(ready); err != nil {
		pipe.Close()
		return nil, err
	}

	return pipe, nil
}

func ReportReadyFromConfig(cfg config.Config, addr net.Addr, endpointsAddr net.Addr) (*os.File, error) {
	tcpAddr, ok := addr.(*net.TCPAddr)
	if !ok {
		return nil, fmt.Errorf("expected a TCP address, got %s", addr.Network())
	}

	ready := Ready{Address: addr.String(), Port: tcpAddr.Port}

	if endpointsAddr != nil {
		endpointsTcpAddr, ok := endpointsAddr.(*net.TCPAddr)
		if !ok {
			return nil, fmt.Errorf("expected a TCP endpoints address, got %s", endpointsAddr.Network())
		}

		ready.EndpointsAddress = endpointsAddr.String()
		ready.EndpointsPort = endpointsTcpAddr.Port
	}

	return ReportReady(cfg.ReadyFd, ready)
}

func ReadControl(pipe *os.File, apply func(Control)) {
	defer pipe.Close()

	decoder := json.NewDecoder(pipe)
	for {
		var control Control
		if err := decoder.Decode(&control); err != nil {
			return
		}

		apply(control)
	}
}

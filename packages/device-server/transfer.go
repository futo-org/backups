package main

import (
	"context"
	"encoding/json"
	"os"
	"strconv"
	"sync"
	"time"
)

type bandwidth struct {
	BytesPerSec int    `json:"bytesPerSec"`
	QuietHours  string `json:"quietHours"`
}

type transferOptions struct {
	Connections, PackSizeMiB int
	Throttle                 bandwidth
}

type transferControl struct {
	mu      sync.Mutex
	options transferOptions
	changed chan struct{}
}

func (control *transferControl) update(options transferOptions) {
	control.mu.Lock()
	defer control.mu.Unlock()
	if control.options == options {
		return
	}
	control.options = options
	if control.changed != nil {
		close(control.changed)
		control.changed = nil
	}
}

func (control *transferControl) snapshot() (transferOptions, <-chan struct{}) {
	if control == nil {
		return transferOptions{}, nil
	}
	control.mu.Lock()
	defer control.mu.Unlock()
	if control.changed == nil {
		control.changed = make(chan struct{})
	}
	return control.options, control.changed
}

func (options transferOptions) streamEnvironment(env []string) []string {
	if options.Connections > 0 {
		env = append(env, "FUTO_UPLOAD_CONNECTIONS="+strconv.Itoa(options.Connections))
	}
	if options.PackSizeMiB > 0 {
		env = append(env, "FUTO_PACK_SIZE_MIB="+strconv.Itoa(options.PackSizeMiB))
	}
	return env
}

func (options transferOptions) proxyEnvironment(env []string) []string {
	if zone, ok := os.LookupEnv("TZ"); ok {
		env = append(env, "TZ="+zone)
	}
	return append(env, "RESTIC_PROXY_THROTTLE_BYTES_PER_SEC="+strconv.Itoa(options.Throttle.BytesPerSec),
		"RESTIC_PROXY_THROTTLE_QUIET_HOURS="+options.Throttle.QuietHours)
}

func (control *transferControl) monitor(parent *os.File, changed <-chan struct{}, stopProxy context.CancelFunc) func() {
	if changed == nil {
		return func() {}
	}
	stop, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		encoder := json.NewEncoder(parent)
		for {
			select {
			case <-stop:
				return
			case <-changed:
				next, signal := control.snapshot()
				changed = signal
				_ = parent.SetWriteDeadline(time.Now().Add(2 * time.Second))
				if encoder.Encode(struct {
					Type     string    `json:"type"`
					Throttle bandwidth `json:"throttle"`
				}{"throttle", next.Throttle}) != nil {
					stopProxy()
					return
				}
			}
		}
	}()
	return func() { close(stop); <-done }
}

package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"time"
)

const desktopApp = "/usr/bin/futo-backups"

func desktopInstalled() (bool, error) {
	_, err := os.Stat(desktopApp)
	if os.IsNotExist(err) {
		return false, nil
	}
	return err == nil, err
}

func controlPath(dir *os.File) string {
	return fmt.Sprintf("/proc/self/fd/%d/desktop.sock", dir.Fd())
}

func (s *server) desktopControl(ctx context.Context, stop context.CancelFunc) (func(), error) {
	dir, err := os.Open(s.dir)
	if err != nil {
		return nil, err
	}
	path := controlPath(dir)
	_ = os.Remove(path)
	listener, err := net.Listen("unix", path)
	if err != nil {
		dir.Close()
		return nil, err
	}
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
			installed, err := desktopInstalled()
			if err == nil {
				s.mu.Lock()
				_, _ = io.WriteString(conn, s.reconcileDesktopLocked(ctx, stop, installed))
				s.mu.Unlock()
			}
			conn.Close()
		}
	}()
	return func() { listener.Close(); dir.Close() }, nil
}

func (s *server) reconcileDesktopLocked(ctx context.Context, stop context.CancelFunc, installed bool) string {
	if ctx.Err() != nil {
		return "busy"
	}
	if installed == s.managed {
		return "ready"
	}
	if s.switching || s.active != nil && s.active.Action != "scan" {
		return "busy"
	}
	stop()
	return "restart"
}

func ensureDesktopMode(ctx context.Context, dir string) error {
	root, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	for attempt := 0; attempt < 2; attempt++ {
		conn, err := (&net.Dialer{}).DialContext(ctx, "unix", controlPath(root))
		if err != nil {
			return errors.New("cannot reach the device service. Restart futo-backups-devices.service when backups are idle")
		}
		_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
		reply, err := io.ReadAll(io.LimitReader(conn, 16))
		conn.Close()
		if err != nil {
			return err
		}
		switch string(reply) {
		case "ready":
			return nil
		case "busy":
			return errors.New("wait for the current device task to finish, then open device backups again")
		case "restart":
			if attempt != 0 || exec.CommandContext(ctx, "/usr/bin/systemctl", "--user", "restart", "futo-backups-devices.service").Run() != nil {
				return errors.New("could not restart the device service after the package change")
			}
		default:
			return errors.New("cannot determine the current device service mode")
		}
	}
	return errors.New("cannot switch the device service mode")
}

package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

func desktopDirectory() (string, error) {
	root := os.Getenv("XDG_DATA_HOME")
	if !filepath.IsAbs(root) {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		root = filepath.Join(home, ".local", "share")
	}
	return filepath.Join(root, "futo-backups", "devices"), nil
}

func privateDirectory(dir string) error {
	if !filepath.IsAbs(dir) {
		return errors.New("expected absolute path")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return errors.New("the device directory must be private to the current user")
	}
	return nil
}

func notifyDesktop() error {
	path := os.Getenv("NOTIFY_SOCKET")
	if path == "" {
		return nil
	}
	conn, err := net.Dial("unixgram", path)
	if err != nil {
		return err
	}
	defer conn.Close()
	_, err = conn.Write([]byte("READY=1"))
	return err
}

func openDesktop(dir string) error {
	if len(os.Args) > 2 {
		n, err := strconv.ParseUint(os.Args[2], 10, 16)
		if err != nil || n == 0 {
			return errors.New("invalid upload connection limit")
		}
		if err := writePrivate(filepath.Join(dir, "connections"), []byte(strconv.FormatUint(n, 10))); err != nil {
			return err
		}
	} else {
		if err := os.Remove(filepath.Join(dir, "connections")); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	if err := exec.CommandContext(ctx, "/usr/bin/systemctl", "--user", "enable", "--now", "futo-backups-devices.service").Run(); err != nil {
		return errors.New("could not enable and start device backups. Run this command in a systemd user session")
	}
	if err := ensureDesktopMode(ctx, dir); err != nil {
		return err
	}
	for ctx.Err() == nil {
		data, err := os.ReadFile(filepath.Join(dir, "port"))
		port, parse := strconv.ParseUint(string(data), 10, 16)
		if err == nil && parse == nil && port > 0 {
			token := randomHex(32)
			if err := writePrivate(filepath.Join(dir, "invite"), []byte(token)); err != nil {
				return err
			}
			fmt.Printf("http://127.0.0.1:%d/#%s\n", port, token)
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	return ctx.Err()
}

func (s *server) listen() (net.Listener, error) {
	if s.embedded {
		return net.Listen("unix", filepath.Join(s.dir, "dashboard.sock"))
	}
	if !s.desktop {
		return net.Listen("tcp", ":8765")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	port := strconv.Itoa(listener.Addr().(*net.TCPAddr).Port)
	if err := writePrivate(filepath.Join(s.dir, "port"), []byte(port)); err != nil {
		listener.Close()
		return nil, err
	}
	return listener, nil
}

var helpers string

func command(ctx context.Context, tool string, args ...string) *exec.Cmd {
	if helpers == "" {
		return exec.CommandContext(ctx, tool, args...)
	}
	if tool == "restic" || tool == "restic-proxy" {
		return exec.CommandContext(ctx, filepath.Join(helpers, tool), args...)
	}
	dir := filepath.Join(helpers, "runtime")
	return exec.CommandContext(ctx, filepath.Join(dir, "loader"), append([]string{"--library-path", dir, filepath.Join(dir, tool)}, args...)...)
}

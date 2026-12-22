package main

import (
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
)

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

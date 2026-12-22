package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/restic/restic/internal/backend"
	"github.com/restic/restic/internal/backend/rest"
	"github.com/restic/restic/internal/backend/retry"
	"github.com/restic/restic/internal/backend/sema"
	"github.com/restic/restic/internal/repository"
	"github.com/restic/restic/internal/restic"
)

var validDevice = regexp.MustCompile("^(?:[a-fA-F0-9]{8}-[a-fA-F0-9]{16}|[a-fA-F0-9]{40})$")
var invalid = errors.New("invalid backup")
var disconnected = errors.New("device connection failed")
var unencrypted = errors.New("encryption not confirmed")
var incomplete = errors.New("incomplete capture")
var output = json.NewEncoder(os.Stdout)
var outputLock sync.Mutex
var responseCode = regexp.MustCompile("unexpected HTTP response [(]([45][0-9]{2})[)]")
var lockLost = errors.New("repository lock lost")

func report(value any) error {
	outputLock.Lock()
	defer outputLock.Unlock()
	return output.Encode(value)
}

func failureCode(ctx context.Context, err error) string {
	if ctx.Err() != nil {
		return "cancelled"
	}
	switch {
	case errors.Is(err, invalid):
		return "invalid"
	case errors.Is(err, disconnected):
		return "device"
	case errors.Is(err, unencrypted):
		return "encryption"
	case errors.Is(err, incomplete):
		return "incomplete"
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return "local-space"
	case errors.Is(err, lockLost):
		return "lock"
	}
	if m := responseCode.FindStringSubmatch(err.Error()); m != nil {
		return "http-" + m[1]
	}
	var networkError net.Error
	if errors.As(err, &networkError) {
		return "network"
	}
	return "storage"
}

func reliableStorage(be backend.Backend) backend.Backend {
	return retry.New(sema.NewBackend(be), 90*time.Second, func(_ string, _ error, delay time.Duration) {
		if delay >= 0 {
			report(map[string]any{"retrying": true})
		}
	}, func(_ string, _ int) { report(map[string]any{"retrying": false}) })
}

var openDevice = connectDevice

func main() {
	if len(os.Args) != 4 || !validDevice.MatchString(os.Args[1]) || (os.Args[2] != "usb" && os.Args[2] != "wifi") || (os.Args[3] != "full" && os.Args[3] != "incremental") {
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1], os.Args[2] == "wifi", os.Args[3] == "full"); err != nil {
		fmt.Fprint(os.Stderr, failureCode(ctx, err))
		os.Exit(1)
	}
}

func run(ctx context.Context, id string, wifi, full bool) error {
	cfg, err := rest.ParseConfig(os.Getenv("RESTIC_REPOSITORY"))
	if err != nil || cfg.URL.Hostname() != "127.0.0.1" || cfg.URL.Scheme != "http" || cfg.URL.User == nil || os.Getenv("RESTIC_PASSWORD") == "" {
		return invalid
	}
	transport := &http.Transport{ResponseHeaderTimeout: 3 * time.Minute, IdleConnTimeout: time.Minute}
	defer transport.CloseIdleConnections()
	cfg.Connections = uint(transferConnections())
	backend, err := rest.Open(ctx, *cfg, transport, func(string, ...any) {})
	if err != nil {
		return err
	}
	defer backend.Close()
	store := reliableStorage(backend)
	var cache *staging
	resume := os.Getenv("FUTO_DEVICE_RESUME") == "1"
	if dir := os.Getenv("FUTO_DEVICE_CACHE"); dir != "" {
		cache, err = newStaging(store, dir)
		if err != nil {
			return err
		}
		store = cache
	} else if resume {
		return invalid
	} else {
		store = &directStorage{Backend: store}
	}
	repo, err := repository.New(store, repository.Options{PackSize: transferPackSize()})
	if err != nil {
		return err
	}
	if err = repo.SearchKey(ctx, os.Getenv("RESTIC_PASSWORD"), 20, ""); err != nil {
		return err
	}
	lock, locked, err := repository.Lock(ctx, repo, false, 0, func(string) {}, func(string, ...any) {})
	if err != nil {
		return err
	}
	defer lock.Unlock()
	if resume {
		res, err := cache.upload(locked, repo, id)
		if err != nil {
			return err
		}
		return report(res)
	}
	if err = repo.LoadIndex(locked, nil); err != nil {
		return err
	}
	captureCtx := locked
	var stopUploads func()
	if cache != nil {
		cache.locked = locked
		captureCtx = ctx
		stopUploads = cache.startUploads(locked)
	}
	result, err := capture(captureCtx, repo, id, full, cache, func(c *captureState) error {
		link, err := openDevice(id, wifi, c.parent == nil)
		if err != nil {
			return err
		}
		defer link.close()
		return c.serve(link)
	})
	if stopUploads != nil {
		stopUploads()
	}
	if err != nil {
		if locked.Err() != nil && ctx.Err() == nil {
			return lockLost
		}
		return err
	}
	if cache != nil {
		if err := cache.seal(result, repo.Config().ID, id); err != nil {
			return err
		}
	}
	return report(result)
}

func deviceTag(id string) string {
	return "futo-apple-" + restic.Hash([]byte(strings.ToLower(id))).String()
}

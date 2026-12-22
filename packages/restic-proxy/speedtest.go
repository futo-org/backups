package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"syscall"
	"time"

	"restic-proxy/internal/config"
	"restic-proxy/internal/headers"
	"restic-proxy/internal/meta"
	"restic-proxy/internal/speedtest"

	"github.com/rs/zerolog/log"
)

const (
	exitOk        = 0
	exitFailed    = 1
	exitUsage     = 2
	exitCancelled = 130

	cancelDeadline = 1900 * time.Millisecond
	apiConnections = 4
)

func runSpeedTest(args []string, stdin io.Reader, stdout io.Writer) int {
	flags := flag.NewFlagSet("speed-test", flag.ContinueOnError)
	connections := flags.Int("connections", 0, "the number of connections backups use on this machine")
	automatic := flags.Bool("automatic", false, "run the short test")
	cancelOnStdinClose := flags.Bool("cancel-on-stdin-close", false, "cancel when standard input closes")
	if code, ok := parseFlags(flags, args); !ok {
		return code
	}
	if *connections < 1 {
		fmt.Fprintln(os.Stderr, "--connections must be 1 or more")
		return exitUsage
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	defer exitSoonAfter(ctx)()
	// A closed stdout must reach the writer as an error, so that the test is cancelled on the server too.
	signal.Ignore(syscall.SIGPIPE)
	if *cancelOnStdinClose {
		go func() {
			_, _ = io.Copy(io.Discard, stdin)
			cancel()
		}()
	}

	session := speedtest.Start(ctx, stdout, cancel)
	options, err := speedTestOptions(*connections, *automatic)
	if err != nil {
		log.Error().Err(err).Msg("failed to parse config")
		_ = session.Fail(&speedtest.Failure{Reason: speedtest.Unavailable, Message: "The configuration is not valid"})
		return exitFailed
	}

	err = session.Run(options)
	switch {
	case err == nil:
		return exitOk
	case errors.Is(err, speedtest.ErrCancelled):
		return exitCancelled
	default:
		return exitFailed
	}
}

func exitSoonAfter(ctx context.Context) func() bool {
	return context.AfterFunc(ctx, func() {
		time.Sleep(cancelDeadline)
		os.Exit(exitCancelled)
	})
}

func speedTestOptions(connections int, automatic bool) (speedtest.Options, error) {
	cfg, err := loadConfig(config.LoadClientConfig)
	if err != nil {
		return speedtest.Options{}, err
	}

	host := map[string]string{"x-host-os": runtime.GOOS}
	http.DefaultTransport = headers.Wrap(headers.Wrap(speedtest.NewTransport(apiConnections), host), cfg.Headers)

	return speedtest.Options{
		FindApi:      func() (meta.Api, error) { return meta.ApiFromConfig(cfg) },
		SessionToken: cfg.SessionToken,
		Headers:      cfg.Headers,
		Connections:  connections,
		Automatic:    automatic,
	}, nil
}

func parseFlags(flags *flag.FlagSet, args []string) (int, bool) {
	err := flags.Parse(args)
	if errors.Is(err, flag.ErrHelp) {
		return exitOk, false
	}
	if err != nil {
		return exitUsage, false
	}
	if flags.NArg() > 0 {
		fmt.Fprintf(flags.Output(), "unexpected argument %q\n", flags.Arg(0))
		return exitUsage, false
	}

	return exitOk, true
}

package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"time"

	"restic-proxy/internal/client"
	"restic-proxy/internal/config"
	"restic-proxy/internal/headers"
	"restic-proxy/internal/ipc"
	"restic-proxy/internal/meta"
	"restic-proxy/internal/proxy"
	"restic-proxy/internal/sources"

	"github.com/rs/zerolog"
	"github.com/rs/zerolog/hlog"
	"github.com/rs/zerolog/log"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "check-retention" {
		if err := sources.CheckRetention(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "check-sources" {
		stamp, err := sources.Check(os.Args[2:])
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		fmt.Println(stamp)
		return
	}
	zerolog.TimeFieldFormat = time.RFC3339
	zerolog.TimestampFunc = func() time.Time { return time.Now().UTC() }

	cfg, err := config.LoadConfig()
	if err != nil {
		log.Error().Err(err).Msg("failed to parse config")
		os.Exit(3)
	}

	zerolog.SetGlobalLevel(cfg.LogLevel.Level)

	if cfg.LogPretty.Pretty {
		log.Logger = log.Output(zerolog.ConsoleWriter{Out: os.Stderr, TimeFormat: time.RFC3339})
	}

	log.Info().Str("wellknown", cfg.WellKnown).Msg("Loaded config for restic proxy")

	http.DefaultTransport = headers.Wrap(http.DefaultTransport, cfg.Headers)

	api, err := meta.ApiFromConfig(cfg)
	if err != nil {
		log.Error().Err(err).Msg("failed to find API url")
		os.Exit(4)
	}

	log.Info().Str("api_url", api.Url).Msg("Resolved API")

	listen := fmt.Sprintf("%s:%d", cfg.Host, cfg.Port)
	listener, err := net.Listen("tcp", listen)
	if err != nil {
		log.Error().Err(err).Msg("failed to bind listener")
		os.Exit(6)
	}

	var endpointsListener net.Listener
	var endpointsAddr net.Addr
	if cfg.EndpointsListen != "" {
		endpointsListener, err = net.Listen("tcp", cfg.EndpointsListen)
		if err != nil {
			log.Error().Err(err).Msg("failed to bind endpoints listener")
			os.Exit(8)
		}

		endpointsAddr = endpointsListener.Addr()
	}

	parent, err := ipc.ReportReadyFromConfig(cfg, listener.Addr(), endpointsAddr)
	if err != nil {
		log.Error().Err(err).Msg("failed to push address to parent process")
		os.Exit(7)
	}

	client := client.New(api)
	proxy := proxy.New(client, cfg.SessionToken, cfg.SmartAutoRepository)
	proxy.AddHeaders(cfg.Headers)
	if err := proxy.Throttle(cfg.ThrottleBytesPerSec, cfg.ThrottleQuietHours); err != nil {
		log.Error().Err(err).Msg("failed to apply the configured throttle")
		os.Exit(5)
	}

	server := newServer(proxy)
	servers := []*http.Server{server}

	if endpointsListener != nil {
		endpointsServer := newServer(proxy.Endpoints())
		servers = append(servers, endpointsServer)

		go func() {
			log.Info().Str("address", endpointsListener.Addr().String()).Msg("Listening for restic endpoint requests")
			if err := endpointsServer.Serve(endpointsListener); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Fatal().Err(err).Msg("endpoints server stopped")
			}
		}()
	}

	if parent != nil && cfg.ProgressIntervalMs > 0 {
		go func() {
			err := ipc.ReportProgress(context.Background(), parent, time.Duration(cfg.ProgressIntervalMs)*time.Millisecond, func() ipc.Progress {
				return ipc.Progress{UploadedBytes: proxy.Uploaded(), Repositories: proxy.Traffic()}
			})
			log.Debug().Err(err).Msg("Stopped reporting upload progress")
		}()
	}

	if parent != nil {
		go func() {
			ipc.ReadControl(parent, func(control ipc.Control) {
				switch control.Type {
				case ipc.ControlThrottle:
					applyThrottle(proxy, control.Throttle)
				case ipc.ControlNetworkChanged:
					proxy.NetworkChanged()
				case ipc.ControlEndpoints:
					applyEndpoints(proxy, control.Endpoints)
				default:
					log.Warn().Str("type", string(control.Type)).Msg("Ignored an unknown control message")
				}
			})

			log.Info().Msg("Parent process exited, shutting down")

			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			for _, server := range servers {
				_ = server.Shutdown(ctx)
			}
		}()
	}

	log.Info().Str("address", listener.Addr().String()).Msg("Listening for requests")
	log.Info().Msg(fmt.Sprintf("Point restic at rest:http://<REPOSITORY>:<TOKEN>@%s", listener.Addr().String()))

	if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal().Err(err).Msg("server stopped")
	}
}

func newServer(handler http.Handler) *http.Server {
	return &http.Server{
		Handler:           hlog.NewHandler(log.Logger)(hlog.MethodHandler("method")(hlog.URLHandler("path")(hlog.RemoteAddrHandler("remote_addr")(handler)))),
		ReadHeaderTimeout: 30 * time.Second,
	}
}

func applyEndpoints(handler *proxy.Handler, control *ipc.EndpointsControl) {
	if control == nil {
		log.Warn().Msg("Ignored an endpoints control message without endpoints")
		return
	}

	endpoints := make([]proxy.Endpoint, 0, len(control.Endpoints))
	for _, endpoint := range control.Endpoints {
		endpoints = append(endpoints, proxy.Endpoint{Name: endpoint.Name, SecretHash: endpoint.SecretHash, RepositoryId: endpoint.RepositoryId})
	}

	handler.SetEndpoints(control.SessionToken, endpoints)
	log.Info().Int("endpoints", len(endpoints)).Msg("Endpoints updated")
}

func applyThrottle(handler *proxy.Handler, throttle *ipc.ThrottleControl) {
	if throttle == nil {
		log.Warn().Msg("Ignored a throttle control message without a throttle")
		return
	}

	if err := handler.Throttle(throttle.BytesPerSec, throttle.QuietHours); err != nil {
		log.Error().Err(err).Msg("Ignored an unusable throttle update")
		return
	}

	log.Info().Int("bytes_per_sec", throttle.BytesPerSec).Str("quiet_hours", throttle.QuietHours).Msg("Throttle updated")
}

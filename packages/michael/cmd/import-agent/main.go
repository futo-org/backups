package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"michael/internal/importer"
)

func gatewayURL(raw string) (string, bool) {
	endpoint, err := url.Parse(raw)
	if err != nil || endpoint.Scheme != "https" || endpoint.Hostname() == "" || endpoint.User != nil ||
		endpoint.Path != "" || strings.ContainsAny(raw, "?#") {
		return "", false
	}
	return endpoint.String(), true
}

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer cancel()
	endpoint, ok := gatewayURL(os.Getenv("IMPORT_GATEWAY"))
	if !ok {
		log.Fatal("invalid gateway URL")
	}
	cert, err := tls.LoadX509KeyPair(os.Getenv("IMPORT_TLS_CERT"), os.Getenv("IMPORT_TLS_KEY"))
	if err != nil {
		log.Fatal("invalid client identity")
	}
	ca, err := os.ReadFile(os.Getenv("IMPORT_GATEWAY_CA"))
	pool := x509.NewCertPool()
	if err != nil || !pool.AppendCertsFromPEM(ca) {
		log.Fatal("invalid gateway CA")
	}
	mbps, err := strconv.ParseInt(os.Getenv("IMPORT_MBPS"), 10, 64)
	if err != nil || mbps < 25 || mbps > 1000 {
		log.Fatal("expected 25 to 1000 Mbit/s")
	}
	transport := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS13}}
	agent := importer.Agent{Gateway: endpoint, Mbps: mbps, Client: &http.Client{Transport: transport, Timeout: 125 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	for ctx.Err() == nil {
		done, err := agent.Step(ctx)
		if err != nil {
			log.Print("transfer interrupted")
		}
		if !done {
			select {
			case <-ctx.Done():
				return
			case <-time.After(4 * time.Second):
			}
		}
	}
}

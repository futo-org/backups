package main

import (
	"crypto/tls"
	"crypto/x509"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"michael/internal/config"
	"michael/internal/importer"
	"michael/internal/storage"
)

func must(key string) string {
	v := os.Getenv(key)
	if v == "" {
		log.Fatal("missing " + key)
	}
	return v
}
func main() {
	pem, err := os.ReadFile(must("IMPORT_CLIENT_CA"))
	pool := x509.NewCertPool()
	if err != nil || !pool.AppendCertsFromPEM(pem) {
		log.Fatal("invalid agent CA")
	}
	rgwCA, err := os.ReadFile(must("IMPORT_RGW_CA"))
	rgwPool := x509.NewCertPool()
	if err != nil || !rgwPool.AppendCertsFromPEM(rgwCA) {
		log.Fatal("invalid RGW CA")
	}
	endpoint := must("IMPORT_RGW_ENDPOINT")
	if u, e := url.Parse(endpoint); e != nil || u.Scheme != "https" || u.Host == "" {
		log.Fatal("invalid RGW endpoint")
	}
	cc := config.ClusterConfig{S3AccessKeyID: must("IMPORT_RGW_ACCESS"), S3SecretAccessKey: must("IMPORT_RGW_SECRET"), S3Region: must("IMPORT_RGW_REGION"), S3ForcePathStyle: true}
	g := importer.Gateway{Cluster: must("IMPORT_CLUSTER"), Worker: "http://127.0.0.1:3046", Token: must("IMPORT_RPC_TOKEN"), Nodes: map[string]bool{}, Target: storage.NewS3StorageForCluster(cc, storage.S3Options{Endpoint: endpoint, RootCAs: rgwPool})}
	for _, n := range strings.Split(must("IMPORT_NODES"), ",") {
		if n != "" {
			g.Nodes[n] = true
		}
	}
	local := http.Server{Addr: "127.0.0.1:3045", Handler: g.Local(), ReadTimeout: 10 * time.Second}
	go func() { log.Fatal(local.ListenAndServe()) }()
	server := http.Server{Addr: ":8443", Handler: g.Agents(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 90 * time.Second, WriteTimeout: 125 * time.Second, TLSConfig: &tls.Config{ClientCAs: pool, ClientAuth: tls.RequireAndVerifyClientCert, MinVersion: tls.VersionTLS13}}
	log.Fatal(server.ListenAndServeTLS(must("IMPORT_TLS_CERT"), must("IMPORT_TLS_KEY")))
}

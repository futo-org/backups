package importer

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"michael/internal/auth"
	"michael/internal/config"
	"michael/internal/handlers"
	"michael/internal/storage"
)

type bucket struct {
	mu    sync.Mutex
	files map[string][]byte
}

func (b *bucket) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	defer b.mu.Unlock()
	_, key, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	if r.URL.Query().Has("list-type") {
		prefix := r.URL.Query().Get("prefix")
		fmt.Fprint(w, "<ListBucketResult>")
		dirs := map[string]bool{}
		for _, k := range slices.Sorted(maps.Keys(b.files)) {
			data := b.files[k]
			if !strings.HasPrefix(k, prefix) {
				continue
			}
			if r.URL.Query().Get("delimiter") == "/" {
				if part, _, ok := strings.Cut(strings.TrimPrefix(k, prefix), "/"); ok {
					dirs[prefix+part+"/"] = true
					continue
				}
			}
			fmt.Fprintf(w, "<Contents><Key>%s</Key><Size>%d</Size><ETag>etag</ETag></Contents>", k, len(data))
		}
		for k := range dirs {
			fmt.Fprintf(w, "<CommonPrefixes><Prefix>%s</Prefix></CommonPrefixes>", k)
		}
		fmt.Fprint(w, "<IsTruncated>false</IsTruncated></ListBucketResult>")
		return
	}
	switch r.Method {
	case "PUT":
		if b.files == nil {
			b.files = map[string][]byte{}
		}
		if key != "" {
			if _, ok := b.files[key]; ok && r.Header.Get("If-None-Match") == "*" {
				w.WriteHeader(412)
				return
			}
			b.files[key], _ = io.ReadAll(r.Body)
		}
		w.WriteHeader(200)
	case "DELETE":
		if key == "" {
			b.files = nil
		} else {
			delete(b.files, key)
		}
		w.WriteHeader(204)
	default:
		if b.files == nil {
			w.WriteHeader(404)
			return
		}
		if key == "" {
			w.WriteHeader(200)
			return
		}
		data, ok := b.files[key]
		if !ok {
			w.WriteHeader(404)
			return
		}
		http.ServeContent(w, r, key, time.Time{}, bytes.NewReader(data))
	}
}
func fixture(t *testing.T, files map[string][]byte) *sourceClient {
	return sourceFixture(t, &bucket{files: files})
}

func sourceFixture(t *testing.T, handler http.Handler) *sourceClient {
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	return &sourceClient{s3.New(s3.Options{BaseEndpoint: aws.String(srv.URL), Region: "us-east-1", UsePathStyle: true, Credentials: credentials.NewStaticCredentialsProvider("example", "fixture", ""), RetryMaxAttempts: 1}), Source{Region: "us-east-1", Provider: "aws", Bucket: "example", Access: "example", Secret: "fixture", Prefix: ""}, 2048, nil}
}
func TestRejectUnsafeSources(t *testing.T) {
	for _, prefix := range []string{"../", "/", "abc//", "a/./", "a\\b/"} {
		if safePrefix(prefix) {
			t.Fatal(prefix)
		}
	}
	for _, addr := range []string{"127.0.0.1", "10.40.20.2", "::1", "169.254.169.254", "::ffff:192.168.0.1", "100.64.0.1", "fd00::1"} {
		if publicIP(netip.MustParseAddr(addr)) {
			t.Fatal(addr)
		}
	}
	if sourceHost("aws", "us-east-1.example.org") != "" || sourceHost("b2", "eu-central-003") == "" {
		t.Fatal("host validation")
	}
	scan, e := fixture(t, map[string][]byte{"config": []byte("not restic"), "files/file": {}}).discover(t.Context())
	if e != nil || len(scan.Candidates) != 1 || scan.Candidates[0].Reason != "invalid" {
		t.Fatal(scan, e)
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestRealResticImport(t *testing.T) {
	restic, err := exec.LookPath("restic")
	if err != nil {
		t.Skip("restic not installed")
	}
	for _, v := range []string{"1", "2"} {
		t.Run(v, func(t *testing.T) {
			dir := t.TempDir()
			repo := filepath.Join(dir, "repo")
			run := func(target string, args ...string) []byte {
				cmd := exec.CommandContext(t.Context(), restic, append([]string{"--no-lock", "--no-cache", "-r", target}, args...)...)
				cmd.Dir = dir
				cmd.Env = append(os.Environ(), "RESTIC_PASSWORD=local-import-fixture")
				var stderr bytes.Buffer
				cmd.Stderr = &stderr
				result, e := cmd.Output()
				if e != nil {
					t.Fatalf("%s: %v %s", args[0], e, stderr.String())
				}
				return result
			}
			run(repo, "init", "--repository-version", v)
			for _, s := range []string{"before", "after"} {
				if err := os.WriteFile(filepath.Join(dir, "note"), []byte(s), 0600); err != nil {
					t.Fatal(err)
				}
				run(repo, "backup", "--tag", s, "note")
			}
			files := map[string][]byte{}
			if err := filepath.WalkDir(repo, func(path string, d os.DirEntry, err error) error {
				if err != nil || d.IsDir() {
					return err
				}
				rel, _ := filepath.Rel(repo, path)
				files["folder/repo/"+filepath.ToSlash(rel)], err = os.ReadFile(path)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			src := fixture(t, files)
			scan, err := src.discover(t.Context())
			if err != nil || len(scan.Candidates) != 1 {
				t.Fatal(scan, err)
			}
			item := scan.Candidates[0]
			if item.Reason != "" || item.Snapshots != 2 {
				t.Fatal(item.Reason, item.Snapshots)
			}
			src.src.Prefix = item.Prefix
			locked := map[string][]byte{"folder/repo/locks/transient": {1}}
			for key, value := range files {
				locked[key] = value
			}
			busy := fixture(t, locked)
			if _, _, e := busy.inventory(t.Context(), item.Prefix, nil); e == nil || e.Error() != "locked" {
				t.Fatal("expected lock", e)
			}
			dst := &bucket{}
			destServer := httptest.NewServer(dst)
			defer destServer.Close()
			store := storage.NewS3StorageForCluster(config.ClusterConfig{S3AccessKeyID: "fixture", S3SecretAccessKey: "fixture", S3ForcePathStyle: true, S3Region: "us-east-1"}, storage.S3Options{Endpoint: destServer.URL})
			id := uuid.NewString()
			req := control{ID: id, Digest: item.Digest}
			g := Gateway{Target: store, Cluster: "test", Nodes: map[string]bool{"agent": true}}
			if err := g.prepare(t.Context(), req); err != nil {
				t.Fatal(err)
			}
			req.Provisioned = true
			var objects []Object
			prepared, _, err := src.inventory(t.Context(), item.Prefix, func(chunk []Object) error { objects = append(objects, chunk...); return nil })
			if err != nil || item.Count != len(objects)+1 || item.Digest != prepared.Digest {
				t.Fatal("inconsistent manifest", err)
			}
			cursor := 0
			callback := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/ack" {
					cursor++
					respond(w, struct{}{})
					return
				}
				respond(w, binding{Lease: id, ID: id, Cluster: "test", Object: objects[cursor], Source: src.src})
			}))
			defer callback.Close()
			g.Worker = callback.URL
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				r.TLS = &tls.ConnectionState{VerifiedChains: [][]*x509.Certificate{{{Subject: pkix.Name{CommonName: "agent"}}}}}
				g.Agents().ServeHTTP(w, r)
			}))
			defer gateway.Close()
			agent := Agent{Gateway: gateway.URL, Mbps: 600, Client: gateway.Client(), external: map[string]*http.Client{sourceHost("aws", "us-east-1"): {Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
				if r.Header.Get("If-Match") != "etag" || r.URL.Query().Get("X-Amz-Signature") == "" {
					return nil, errInvalid
				}
				data := files[strings.TrimPrefix(r.URL.Path, "/example/")]
				return &http.Response{StatusCode: 200, ContentLength: int64(len(data)), Body: io.NopCloser(bytes.NewReader(data)), Header: http.Header{}}, nil
			})}}}
			for range objects {
				ok, e := agent.Step(t.Context())
				if !ok || e != nil {
					t.Fatal(e)
				}
			}
			_, configData, e := src.inventory(t.Context(), item.Prefix, nil)
			if e != nil {
				t.Fatal(e)
			}
			for range 2 {
				if err := g.finish(t.Context(), req, item, configData, func() error { return nil }); err != nil {
					t.Fatal(err)
				}
			}
			key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
			token, e := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{"user": uuid.NewString(), "repository": id, "writeOnce": false, "exp": time.Now().Add(time.Hour).Unix()}).SignedString(key)
			if e != nil {
				t.Fatal(e)
			}
			michael := httptest.NewServer(handlers.NewServer(store, auth.Keys{ES256: &key.PublicKey}, nil).Handler())
			defer michael.Close()
			target := "rest:http://restic:" + token + "@" + strings.TrimPrefix(michael.URL, "http://") + "/" + id + "/"
			ids := func(target string) map[string]string {
				var snapshots []struct {
					ID   string
					Tags []string
				}
				if e := json.Unmarshal(run(target, "snapshots", "--json"), &snapshots); e != nil {
					t.Fatal(e)
				}
				m := map[string]string{}
				for _, s := range snapshots {
					m[s.Tags[0]] = s.ID
				}
				return m
			}
			original, imported := ids(repo), ids(target)
			run(target, "check", "--read-data")
			if len(imported) != 2 {
				t.Fatal("lost snapshots")
			}
			for tag, snapshot := range original {
				if snapshot != imported[tag] {
					t.Fatal("changed ID")
				}
				run(target, "restore", snapshot, "--target", tag)
				b, err := os.ReadFile(filepath.Join(dir, tag, "note"))
				if err != nil || string(b) != tag {
					t.Fatal("wrong restore", err)
				}
			}
			if e := g.purge(context.Background(), req); e != nil {
				t.Fatal(e)
			}
			if exists, e := store.CheckBucket(t.Context(), id); e != nil || exists {
				t.Fatal("cleanup failed", e)
			}
		})
	}
}

func TestLargeInventoryStreamsBoundedChunks(t *testing.T) {
	const packs = 200001
	key, err := json.Marshal(map[string]any{"kdf": "scrypt", "n": 4096, "r": 8, "p": 1, "salt": make([]byte, 64), "data": make([]byte, 64)})
	if err != nil {
		t.Fatal(err)
	}
	metadata := make([]byte, 100)
	b := &bucket{files: map[string][]byte{
		"config": metadata, "keys/" + digest(key): key, "index/" + digest(metadata): metadata, "snapshots/" + digest(metadata): metadata,
	}}
	src := sourceFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("prefix") != "data/" {
			b.ServeHTTP(w, r)
			return
		}
		start, _ := strconv.Atoi(q.Get("continuation-token"))
		end := min(start+1000, packs)
		fmt.Fprint(w, "<ListBucketResult>")
		for i := start; i < end; i++ {
			fmt.Fprintf(w, "<Contents><Key>data/00/%064x</Key><Size>52428800</Size><ETag>etag</ETag></Contents>", i)
		}
		if end < packs {
			fmt.Fprintf(w, "<IsTruncated>true</IsTruncated><NextContinuationToken>%d</NextContinuationToken>", end)
		}
		fmt.Fprint(w, "</ListBucketResult>")
	}))
	src.budget = 0
	streamed := 0
	item, _, err := src.inventory(t.Context(), "", func(chunk []Object) error {
		if len(chunk) > manifestChunk || len(chunk) == 0 || streamed%manifestChunk != 0 {
			t.Fatalf("bad chunk at %d, length %d", streamed, len(chunk))
		}
		streamed += len(chunk)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	summary, err := json.Marshal(item)
	if err != nil || len(summary) > 1024 || item.Count != packs+4 || streamed != item.Count-1 || item.Bytes <= 10_000_000_000_000 {
		t.Fatal("unexpected summary", item, streamed, err)
	}
}

func TestCleanupContinuesAfterBatch(t *testing.T) {
	dst := &bucket{files: map[string][]byte{marker: []byte("marker")}}
	for i := 0; i <= cleanupBatch; i++ {
		dst.files[fmt.Sprintf("data/%064x", i)] = []byte("pack")
	}
	server := httptest.NewServer(dst)
	defer server.Close()
	g := Gateway{Target: storage.NewS3StorageForCluster(config.ClusterConfig{S3AccessKeyID: "fixture", S3SecretAccessKey: "fixture", S3ForcePathStyle: true, S3Region: "us-east-1"}, storage.S3Options{Endpoint: server.URL})}
	req := control{ID: uuid.NewString(), Provisioned: true}
	for _, pending := range []bool{true, false} {
		result, err := g.run(t.Context(), "/cleanup", req, nil, nil)
		if err != nil || result.(map[string]bool)["pending"] != pending {
			t.Fatal("unexpected cleanup response", result, err)
		}
	}
	if exists, err := g.Target.CheckBucket(t.Context(), req.ID); err != nil || exists {
		t.Fatal("staging bucket still exists", err)
	}
}

func TestRevokedLeaseInterruptsSourceDownload(t *testing.T) {
	lease := uuid.NewString()
	host := sourceHost("aws", "us-east-1")
	obj := Object{Key: "data/" + strings.Repeat("a", 64), Size: 1024, ETag: "etag"}
	started := make(chan struct{})
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/check" {
			t.Errorf("unexpected operation %s", r.URL.Path)
		}
		select {
		case <-started:
			w.WriteHeader(http.StatusConflict)
		default:
			respond(w, struct{}{})
		}
	}))
	defer worker.Close()
	g := Gateway{Nodes: map[string]bool{"agent": true}, Worker: worker.URL}
	agents := g.Agents()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/claim" {
			respond(w, transfer{lease, "https://" + host + "/pack", "aws", "us-east-1", obj})
			return
		}
		if r.Header.Get("X-Import-Lease") != lease || r.URL.Path != "/check" {
			t.Errorf("unexpected request %s", r.URL.Path)
		}
		r.TLS = &tls.ConnectionState{VerifiedChains: [][]*x509.Certificate{{{Subject: pkix.Name{CommonName: "agent"}}}}}
		agents.ServeHTTP(w, r)
	}))
	defer gateway.Close()
	agent := Agent{Gateway: gateway.URL, Client: gateway.Client(), Mbps: 600, external: map[string]*http.Client{
		host: {Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
			close(started)
			<-r.Context().Done()
			return nil, r.Context().Err()
		})},
	}}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	ok, err := agent.Step(ctx)
	if ok || err != nil || ctx.Err() != nil {
		t.Fatal("expected interrupted download", ok, err, ctx.Err())
	}
	select {
	case <-started:
	default:
		t.Fatal("missing download")
	}
}

type blockedWrite struct {
	destination
	started chan struct{}
}

func (b blockedWrite) PutObject(ctx context.Context, _ string, _ string, _ io.Reader, _ int64, _ bool, _ string) error {
	close(b.started)
	<-ctx.Done()
	return ctx.Err()
}

func TestGatewayInterruptsRevokedRGWWrite(t *testing.T) {
	body := make([]byte, 512)
	obj := Object{Key: "data/" + digest(body), Size: int64(len(body)), ETag: "etag"}
	job := binding{ID: uuid.NewString(), Lease: uuid.NewString(), Cluster: "local", Object: obj}
	target := blockedWrite{started: make(chan struct{})}
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/authorize":
			respond(w, job)
		case "/check":
			select {
			case <-target.started:
				w.WriteHeader(http.StatusConflict)
			default:
				respond(w, struct{}{})
			}
		default:
			t.Errorf("unexpected callback %s", r.URL.Path)
		}
	}))
	defer worker.Close()
	g := Gateway{Target: target, Nodes: map[string]bool{"agent": true}, Cluster: "local", Worker: worker.URL}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	req := httptest.NewRequestWithContext(ctx, "POST", "/upload", bytes.NewReader(body))
	req.TLS = &tls.ConnectionState{VerifiedChains: [][]*x509.Certificate{{{Subject: pkix.Name{CommonName: "agent"}}}}}
	req.Header.Set("X-Import-Lease", job.Lease)
	recorder := httptest.NewRecorder()
	g.Agents().ServeHTTP(recorder, req)
	if recorder.Code != 503 || ctx.Err() != nil {
		t.Fatal("write did not stop on revocation", recorder.Code, ctx.Err())
	}
	select {
	case <-target.started:
	default:
		t.Fatal("write never started")
	}
}

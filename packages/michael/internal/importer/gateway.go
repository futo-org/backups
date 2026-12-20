package importer

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"michael/internal/storage"
)

type destination interface {
	storage.Storage
	DeleteEmptyImportBucket(context.Context, string) error
}
type Gateway struct {
	Target                 destination
	Cluster, Token, Worker string
	Nodes                  map[string]bool
}
type control struct {
	Source      Source `json:"source"`
	ID          string `json:"id"`
	Digest      string `json:"digest"`
	Cluster     string `json:"cluster"`
	Provisioned bool   `json:"provisioned"`
}
type binding struct {
	ID      string `json:"id"`
	Lease   string `json:"lease"`
	Source  Source `json:"source"`
	Object  Object `json:"object"`
	Cluster string `json:"cluster"`
}
type transfer struct {
	Lease    string `json:"lease"`
	URL      string `json:"url"`
	Provider string `json:"provider"`
	Region   string `json:"region"`
	Object   Object `json:"object"`
}

func respond(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(value)
}
func (g *Gateway) Local() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || g.Token == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+g.Token)) != 1 {
			w.WriteHeader(403)
			return
		}
		var req control
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768)).Decode(&req) != nil || req.Cluster != g.Cluster {
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "application/x-ndjson")
		w.Header().Set("Cache-Control", "no-store")
		encoder := json.NewEncoder(w)
		controller := http.NewResponseController(w)
		last := time.Time{}
		send := func(value any) error {
			last = time.Now()
			_ = controller.SetWriteDeadline(last.Add(3 * time.Minute))
			if err := encoder.Encode(value); err != nil {
				return err
			}
			return controller.Flush()
		}
		progress := func() error {
			if time.Since(last) < 10*time.Second {
				return nil
			}
			return send(struct{}{})
		}
		if progress() != nil {
			return
		}
		result, err := g.run(r.Context(), r.URL.Path, req, progress, func(objects []Object) error {
			return send(map[string]any{"objects": objects})
		})
		if err != nil {
			code := "unavailable"
			switch err.Error() {
			case "access", "locked", "invalid", "limit", "archive", "changed", "collision":
				code = err.Error()
			}
			_ = send(map[string]string{"error": code})
			return
		}
		_ = send(map[string]any{"result": result})
	})
}
func (g *Gateway) run(ctx context.Context, op string, req control, progress func() error, sink manifestSink) (any, error) {
	if op != "/scan" && uuid.Validate(req.ID) != nil {
		return nil, errInvalid
	}
	if op == "/cleanup" {
		ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
		defer cancel()
		err := g.purge(ctx, req)
		if errors.Is(err, errCleanupPending) {
			return map[string]bool{"pending": true}, nil
		}
		return map[string]bool{"pending": false}, err
	}
	c, err := openSource(req.Source)
	if err != nil {
		return nil, err
	}
	c.progress = progress
	if op == "/scan" {
		return c.discover(ctx)
	}
	if op != "/prepare" || req.Provisioned {
		sink = nil
	}
	item, config, err := c.inventory(ctx, c.src.Prefix, sink)
	if err != nil {
		return nil, err
	}
	if item.Digest != req.Digest {
		return nil, errChanged
	}
	switch op {
	case "/prepare":
		return struct{}{}, g.prepare(ctx, req)
	case "/finish":
		return struct{}{}, g.finish(ctx, req, item, config, progress)
	}
	return nil, errInvalid
}

const marker = ".futo-import"

func (g *Gateway) matches(ctx context.Context, bucket, key, hash string, size int64) error {
	obj, e := g.Target.GetObject(ctx, bucket, key, "")
	if e != nil {
		return errTransient
	}
	defer obj.Body.Close()
	h := sha256.New()
	n, e := io.Copy(h, io.LimitReader(obj.Body, size+1))
	if e != nil {
		return errTransient
	}
	if n != size || hex.EncodeToString(h.Sum(nil)) != hash {
		return errChanged
	}
	return nil
}
func (g *Gateway) prepare(ctx context.Context, req control) error {
	exists, err := g.Target.CheckBucket(ctx, req.ID)
	if err != nil {
		return errTransient
	}
	if exists {
		if req.Provisioned {
			return nil
		}
		if g.matches(ctx, req.ID, marker, digest([]byte(req.Digest)), 64) != nil {
			return errors.New("collision")
		}
		return nil
	}
	if req.Provisioned {
		return errChanged
	}
	if err = g.Target.CreateBucket(ctx, req.ID); err != nil {
		return errTransient
	}
	return g.Target.PutObject(ctx, req.ID, marker, strings.NewReader(req.Digest), 64, true, "")
}
func (g *Gateway) finish(ctx context.Context, req control, c Candidate, config []byte, progress func() error) error {
	if !req.Provisioned {
		return errInvalid
	}
	layoutHash := sha256.New()
	layout := json.NewEncoder(layoutHash)
	foundConfig := false
	err := g.Target.ListObjects(ctx, req.ID, "", func(obj storage.BlobInfo) error {
		switch obj.Name {
		case marker:
			return nil
		case "config":
			foundConfig = true
			return nil
		}
		if err := progress(); err != nil {
			return err
		}
		return layout.Encode(layoutEntry{obj.Name, obj.Size})
	})
	if err != nil {
		return err
	}
	if hex.EncodeToString(layoutHash.Sum(nil)) != c.Layout {
		return errChanged
	}
	if !foundConfig {
		if err = g.Target.DeleteObject(ctx, req.ID, marker); err != nil {
			return errTransient
		}
		if err = g.Target.PutObject(ctx, req.ID, "config", bytes.NewReader(config), int64(len(config)), true, ""); err != nil {
			return errTransient
		}
	}
	return g.matches(ctx, req.ID, "config", c.Config, int64(len(config)))
}

const cleanupBatch = 1000

var errCleanupPending = errors.New("cleanup pending")

func (g *Gateway) purge(ctx context.Context, req control) error {
	exists, e := g.Target.CheckBucket(ctx, req.ID)
	if e != nil {
		return errTransient
	}
	if !exists {
		return nil
	}
	if !req.Provisioned && g.matches(ctx, req.ID, marker, digest([]byte(req.Digest)), 64) != nil {
		return errors.New("collision")
	}
	start := time.Now()
	deleted := 0
	err := g.Target.ListObjects(ctx, req.ID, "", func(o storage.BlobInfo) error {
		if o.Name == marker {
			return nil
		}
		if !req.Provisioned {
			return errors.New("collision")
		}
		if deleted >= cleanupBatch || (deleted > 0 && time.Since(start) >= 15*time.Second) {
			return errCleanupPending
		}
		if err := g.Target.DeleteObject(ctx, req.ID, o.Name); err != nil {
			return err
		}
		deleted++
		return nil
	})
	if err != nil {
		return err
	}
	if e = g.Target.DeleteObject(ctx, req.ID, marker); e != nil {
		return errTransient
	}
	return g.Target.DeleteEmptyImportBucket(ctx, req.ID)
}
func (g *Gateway) callback(ctx context.Context, op, node, lease, reason string) (binding, error) {
	var job binding
	body, _ := json.Marshal(map[string]string{"node": node, "lease": lease, "cluster": g.Cluster, "reason": reason})
	r, err := http.NewRequestWithContext(ctx, "POST", g.Worker+"/"+op, bytes.NewReader(body))
	if err != nil {
		return job, err
	}
	r.Header.Set("Authorization", "Bearer "+g.Token)
	r.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(r)
	if err != nil {
		return job, errTransient
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 32768)).Decode(&job) != nil {
		return job, errDenied
	}
	return job, nil
}
func (g *Gateway) Agents() http.Handler {
	uploads := make(chan struct{}, 2)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.TLS == nil || len(r.TLS.VerifiedChains) == 0 {
			w.WriteHeader(403)
			return
		}
		node := r.TLS.VerifiedChains[0][0].Subject.CommonName
		if !g.Nodes[node] {
			w.WriteHeader(403)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
		defer cancel()
		lease := r.Header.Get("X-Import-Lease")
		if r.URL.Path != "/claim" && uuid.Validate(lease) != nil {
			w.WriteHeader(400)
			return
		}
		switch r.URL.Path {
		case "/claim":
			job, err := g.callback(ctx, "claim", node, "", "")
			if err != nil {
				w.WriteHeader(503)
				return
			}
			if job.Lease == "" {
				w.WriteHeader(204)
				return
			}
			c, e := openSource(job.Source)
			if e != nil || job.Cluster != g.Cluster {
				w.WriteHeader(409)
				return
			}
			signed, e := c.sign(ctx, job.Object)
			if e != nil {
				w.WriteHeader(503)
				return
			}
			respond(w, transfer{job.Lease, signed, c.src.Provider, c.src.Region, job.Object})
		case "/check":
			if _, err := g.callback(ctx, "check", node, lease, ""); err != nil {
				w.WriteHeader(http.StatusConflict)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		case "/upload":
			select {
			case uploads <- struct{}{}:
				defer func() { <-uploads }()
			default:
				w.WriteHeader(http.StatusTooManyRequests)
				return
			}
			job, e := g.callback(ctx, "authorize", node, lease, "")
			if e != nil || job.Lease != lease || uuid.Validate(job.ID) != nil || job.Cluster != g.Cluster || !job.Object.Valid() || r.ContentLength != job.Object.Size {
				w.WriteHeader(409)
				return
			}
			ctx, stop := watchLease(ctx, func(probe context.Context) bool {
				_, err := g.callback(probe, "check", node, lease, "")
				return err == nil
			})
			defer stop()
			data := make([]byte, job.Object.Size)
			if _, e = io.ReadFull(r.Body, data); e != nil {
				w.WriteHeader(400)
				return
			}
			_, hash, _ := strings.Cut(job.Object.Key, "/")
			if digest(data) != hash {
				w.WriteHeader(400)
				return
			}
			if _, e = g.callback(ctx, "authorize", node, lease, ""); e != nil {
				w.WriteHeader(409)
				return
			}
			if e = g.Target.PutObject(ctx, job.ID, job.Object.Key, bytes.NewReader(data), job.Object.Size, true, hash); e != nil && !errors.Is(e, storage.ErrPreconditionFailed) {
				w.WriteHeader(503)
				return
			}
			if e = g.matches(ctx, job.ID, job.Object.Key, hash, job.Object.Size); e != nil {
				w.WriteHeader(503)
				return
			}
			if _, e = g.callback(ctx, "ack", node, lease, ""); e != nil {
				w.WriteHeader(409)
				return
			}
			w.WriteHeader(204)
		case "/fail":
			reason := r.Header.Get("X-Import-Error")
			if reason != "changed" && reason != "access" {
				reason = "unavailable"
			}
			if _, err := g.callback(ctx, "fail", node, lease, reason); err != nil {
				w.WriteHeader(409)
				return
			}
			w.WriteHeader(204)
		default:
			w.WriteHeader(404)
		}
	})
}

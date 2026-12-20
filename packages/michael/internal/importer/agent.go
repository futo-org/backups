package importer

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type Agent struct {
	Gateway  string
	Client   *http.Client
	Mbps     int64
	external map[string]*http.Client
}

func (a *Agent) call(ctx context.Context, path, lease, reason string, data []byte) (*http.Response, error) {
	req, e := http.NewRequestWithContext(ctx, "POST", a.Gateway+path, bytes.NewReader(data))
	if e != nil {
		return nil, errTransient
	}
	req.Header.Set("X-Import-Lease", lease)
	req.Header.Set("X-Import-Error", reason)
	res, e := a.Client.Do(req)
	if e != nil {
		return nil, errTransient
	}
	if res.StatusCode != 200 && res.StatusCode != 204 {
		res.Body.Close()
		return nil, errTransient
	}
	return res, nil
}
func watchLease(parent context.Context, valid func(context.Context) bool) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(parent)
	go func() {
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				probe, done := context.WithTimeout(ctx, 2*time.Second)
				ok := valid(probe)
				done()
				if !ok {
					cancel()
					return
				}
			}
		}
	}()
	return ctx, cancel
}

func (a *Agent) Step(ctx context.Context) (bool, error) {
	res, e := a.call(ctx, "/claim", "", "", nil)
	if e != nil {
		return false, e
	}
	defer res.Body.Close()
	if res.StatusCode == 204 {
		return false, nil
	}
	var task transfer
	if json.NewDecoder(io.LimitReader(res.Body, 32768)).Decode(&task) != nil || task.Lease == "" || !task.Object.Valid() {
		return false, errInvalid
	}
	ctx, cancel := watchLease(ctx, func(probe context.Context) bool {
		response, err := a.call(probe, "/check", task.Lease, "", nil)
		if err != nil {
			return false
		}
		response.Body.Close()
		return response.StatusCode == http.StatusNoContent
	})
	defer cancel()
	b, e := a.download(ctx, task)
	if ctx.Err() != nil {
		return false, nil
	}
	if e != nil {
		reason := "unavailable"
		if errors.Is(e, errChanged) || errors.Is(e, errDenied) {
			reason = e.Error()
		}
		if fail, err := a.call(ctx, "/fail", task.Lease, reason, nil); err == nil {
			fail.Body.Close()
		}
		return false, e
	}
	out, e := a.call(ctx, "/upload", task.Lease, "", b)
	if e != nil {
		if ctx.Err() != nil {
			return false, nil
		}
		if fail, err := a.call(ctx, "/fail", task.Lease, "unavailable", nil); err == nil {
			fail.Body.Close()
		}
		return false, e
	}
	out.Body.Close()
	return true, nil
}
func (a *Agent) download(ctx context.Context, task transfer) ([]byte, error) {
	host := sourceHost(task.Provider, task.Region)
	u, err := url.Parse(task.URL)
	if err != nil || host == "" || u.Host != host || u.Scheme != "https" || u.User != nil || a.Mbps < 1 || a.Mbps > 1000 {
		return nil, errInvalid
	}
	if a.external == nil {
		a.external = make(map[string]*http.Client)
	}
	if a.external[host] == nil {
		a.external[host] = externalClient(host)
	}
	r, err := http.NewRequestWithContext(ctx, "GET", task.URL, nil)
	if err != nil {
		return nil, errInvalid
	}
	r.Header.Set("If-Match", task.Object.ETag)
	res, err := a.external[host].Do(r)
	if err != nil {
		return nil, errTransient
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case 401, 403:
		return nil, errDenied
	case 404, 412:
		return nil, errChanged
	case 200:
	default:
		return nil, errTransient
	}
	if res.ContentLength != task.Object.Size {
		return nil, errChanged
	}
	start := time.Now()
	data := make([]byte, task.Object.Size)
	for n := 0; n < len(data); {
		end := min(n+(512<<10), len(data))
		if _, err = io.ReadFull(res.Body, data[n:end]); err != nil {
			return nil, errTransient
		}
		n = end
		target := time.Duration(int64(n)*8000/a.Mbps) * time.Nanosecond
		if delay := target - time.Since(start); delay > 0 {
			select {
			case <-ctx.Done():
				return nil, errTransient
			case <-time.After(delay):
			}
		}
	}
	_, id, _ := strings.Cut(task.Object.Key, "/")
	if digest(data) != id {
		return nil, errChanged
	}
	return data, nil
}

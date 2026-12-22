package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var snapshotID = regexp.MustCompile("^[0-9a-f]{64}$")

type snapshot struct {
	ID, Hostname string
	Time         time.Time
	Paths, Tags  []string
	Summary      struct {
		Total uint64 `json:"total_bytes_processed"`
		Added uint64 `json:"data_added"`
	}
}
type receipt struct {
	Snapshot     string
	Bytes, Added uint64
}
type storage func(context.Context, state, func([]string) error) error

func (c cloud) withProxy(ctx context.Context, st state, fn func([]string) error) error {
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM|syscall.SOCK_CLOEXEC|syscall.SOCK_NONBLOCK, 0)
	if err != nil {
		return err
	}
	parent := os.NewFile(uintptr(fds[0]), "server")
	child := os.NewFile(uintptr(fds[1]), "proxy")
	defer parent.Close()
	options, changed := c.limits.snapshot()
	proxyContext, stopProxy := context.WithCancel(context.WithoutCancel(ctx))
	defer stopProxy()
	cmd := command(proxyContext, "restic-proxy")
	cmd.Env = []string{"RESTIC_PROXY_READY_FD=3", "RESTIC_PROXY_PORT=0", "RESTIC_PROXY_HOST=127.0.0.1", "RESTIC_PROXY_API_URL=" + c.root, "LOG_LEVEL=error"}
	cmd.Env = options.proxyEnvironment(cmd.Env)
	cmd.ExtraFiles = []*os.File{child}
	err = cmd.Start()
	child.Close()
	if err != nil {
		return errors.New("Could not start the FUTO storage proxy.")
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	var ready struct{ Address string }
	_ = parent.SetReadDeadline(time.Now().Add(15 * time.Second))
	stopStartup := context.AfterFunc(ctx, stopProxy)
	err = json.NewDecoder(parent).Decode(&ready)
	if !stopStartup() || ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		return errors.New("The storage proxy did not start.")
	}
	host, _, err := net.SplitHostPort(ready.Address)
	if err != nil || host != "127.0.0.1" {
		return errors.New("Invalid storage proxy address.")
	}
	endpoint := url.URL{Scheme: "http", Host: ready.Address, User: url.UserPassword(st.Account.Selected.ID, st.Token)}
	stopUpdates := c.limits.monitor(parent, changed, stopProxy)
	defer stopUpdates()
	return fn(options.streamEnvironment([]string{"RESTIC_REPOSITORY=rest:" + endpoint.String(), "RESTIC_PASSWORD=" + st.Password}))
}

func privateCommand(ctx context.Context, env []string, tool string, args ...string) *exec.Cmd {
	c := command(ctx, tool, args...)
	if tool == "device-stream" {
		for _, k := range []string{"FUTO_UPLOAD_CONNECTIONS", "FUTO_PACK_SIZE_MIB", "GOMAXPROCS", "GOMEMLIMIT"} {
			if value := os.Getenv(k); value != "" && !slices.ContainsFunc(env, func(item string) bool { return strings.HasPrefix(item, k+"=") }) {
				env = append(env, k+"="+value)
			}
		}
	}
	c.Env = append([]string{"HOME=" + os.Getenv("HOME"), "PATH=/usr/local/bin:/usr/bin:/bin"}, env...)
	c.Cancel = func() error { return c.Process.Signal(syscall.SIGTERM) }
	c.WaitDelay = 10 * time.Second
	return c
}

func (s *server) readSnapshots(ctx context.Context, st state, create bool) ([]snapshot, error) {
	var items []snapshot
	err := s.storage(ctx, st, func(env []string) error {
		if create {
			probe := privateCommand(ctx, env, "restic", "--no-cache", "cat", "config").Run()
			if probe != nil {
				var exit *exec.ExitError
				if !errors.As(probe, &exit) || exit.ExitCode() != 10 || ctx.Err() != nil || privateCommand(ctx, env, "restic", "init", "--repository-version", "2").Run() != nil {
					return errors.New("Setup was interrupted. Open the device repository with your saved key to finish setup.")
				}
			}
		}
		b, err := privateCommand(ctx, env, "restic", "--no-cache", "snapshots", "--json", "--tag", "futo-iphone-v2").Output()
		if err != nil || json.Unmarshal(b, &items) != nil {
			return errors.New("Cannot open the repository. Check your FUTO recovery key and cloud connection.")
		}
		items = slices.DeleteFunc(items, func(item snapshot) bool {
			return !snapshotID.MatchString(item.ID) || !slices.Equal(item.Paths, []string{"/ready"}) || !slices.Contains(item.Tags, "futo-iphone-v2")
		})
		slices.SortFunc(items, func(a, b snapshot) int { return b.Time.Compare(a.Time) })
		return nil
	})
	return items, err
}

func (s *server) list(ctx context.Context, st state) error {
	items, err := s.readSnapshots(ctx, st, false)
	if err != nil {
		return err
	}
	return s.change(func(n *state) { n.Snapshots = items })
}

func streamFailureCode(stderr string) string {
	text := strings.TrimSpace(stderr)
	return strings.TrimSpace(text[strings.LastIndexByte(text, '\n')+1:])
}

func streamFailure(code string) error {
	switch code {
	case "device":
		return errors.New("Device connection ended. Check trust, unlock the device and retry.")
	case "encryption":
		return errors.New("Apple backup encryption could not be confirmed.")
	case "invalid", "incomplete":
		return errors.New("The device backup did not pass validation. Try a full backup.")
	case "http-401", "http-403":
		return errors.New("FUTO Cloud denied access. Sign in again.")
	case "http-507":
		return errors.New("FUTO Cloud is out of storage.")
	case "local-space":
		return errors.New("Local storage is full. Check free space on the data volume, the cache limit and temporary storage.")
	case "lock":
		return errors.New("Repository lock lost. Refresh recovery points before retrying.")
	case "network":
		return errors.New("Cloud connection lost. Check the network and retry.")
	}
	return errors.New("The stream stopped. Check the connection and refresh recovery points before retrying.")
}

func (s *server) upload(ctx context.Context, st state, e event) (receipt, error) {
	ready, err := s.readReady(&e)
	if err != nil || !ready {
		return receipt{}, errors.New("Cannot find the completed capture on the data volume.")
	}
	s.progress(func(j *job) {
		j.Uploading = true
		j.Cached = e.Cached
		j.Uploaded = max(j.Uploaded, e.Uploaded)
		j.Streamed = e.Streamed
		j.Spilled = e.Spilled
		j.Phase = "Uploading saved data to FUTO Cloud"
	})
	result, err := s.stream(ctx, st, device{ID: e.Device, Transport: e.Transport}, false, e.Cache, true)
	if err != nil {
		if ctx.Err() != nil {
			return receipt{}, ctx.Err()
		}
		return receipt{}, err
	}
	if result.Snapshot != e.Snapshot || result.Bytes != e.Bytes {
		return receipt{}, errors.New("The cloud recovery point did not match the saved capture.")
	}
	return result, nil
}

func (s *server) stream(ctx context.Context, st state, d device, full bool, cache string, resume bool) (receipt, error) {
	var result receipt
	mode := "incremental"
	if full {
		mode = "full"
	}
	err := s.storage(ctx, st, func(env []string) error {
		work, err := os.MkdirTemp("", "futo-device-")
		if err != nil {
			return errors.New("Cannot create temporary storage.")
		}
		defer os.RemoveAll(work)
		if cache != "" {
			dir := s.cachePath(cache)
			if dir == "" {
				return errors.New("Invalid upload identifier.")
			}
			info := s.cacheStatus(st)
			env = append(env, "FUTO_DEVICE_CACHE="+dir, "FUTO_CACHE_RESERVE_BYTES="+strconv.FormatInt(info.Reserve, 10), "FUTO_CACHE_LIMIT_BYTES="+strconv.FormatInt(info.Limit, 10))
			if resume {
				env = append(env, "FUTO_DEVICE_RESUME=1")
			} else {
				s.progress(func(j *job) { j.Caching = true })
			}
		}
		if s.desktop && !s.managed {
			if raw, err := os.ReadFile(filepath.Join(s.dir, "connections")); err == nil {
				if value, err := strconv.ParseUint(string(raw), 10, 16); err == nil && value > 0 {
					env = append(env, "FUTO_UPLOAD_CONNECTIONS="+string(raw))
				}
			}
		}
		cmd := privateCommand(ctx, append(env, "TMPDIR="+work), "device-stream", d.ID, d.Transport, mode)
		output, err := cmd.StdoutPipe()
		if err != nil {
			return err
		}
		var failure bytes.Buffer
		cmd.Stderr = &failure
		if err := cmd.Start(); err != nil {
			return errors.New("Device streaming helper unavailable.")
		}
		scanner := bufio.NewScanner(output)
		uploadDelayed := false
		for scanner.Scan() {
			var p struct {
				receipt
				Received                   *uint64
				Cached, Uploaded, Streamed *int64
				Spilled, UploadDelayed     bool
				Retrying                   *bool
			}
			if json.Unmarshal(scanner.Bytes(), &p) != nil {
				continue
			}
			if p.Snapshot != "" {
				result = p.receipt
				continue
			}
			s.progress(func(j *job) {
				if p.Retrying != nil && *p.Retrying {
					j.Phase = "Retrying the cloud connection"
					return
				}
				if p.Cached != nil {
					j.Cached = max(j.Cached, *p.Cached)
				}
				if p.Spilled {
					j.Spilled = true
				}
				if p.UploadDelayed {
					uploadDelayed = true
				}
				if p.Uploaded != nil {
					uploadDelayed = false
					j.Uploaded = *p.Uploaded
				}
				if p.Streamed != nil {
					j.Streamed = *p.Streamed
				}
				if p.Received != nil {
					j.Received = *p.Received
					j.Added = p.Added
				}
				switch {
				case j.Uploading:
					j.Phase = "Uploading saved data to FUTO Cloud"
				case j.Spilled:
					j.Phase = "Low cache space · streaming new data to FUTO Cloud"
				case j.Caching && uploadDelayed:
					j.Phase = "Caching on this server while retrying the cloud upload"
				case j.Caching:
					j.Phase = "Caching on this server and uploading to FUTO Cloud"
				default:
					j.Phase = "Streaming to FUTO Cloud"
				}
			})
		}
		if scanner.Err() != nil {
			io.Copy(io.Discard, output)
		}
		if err := cmd.Wait(); err != nil {
			code := streamFailureCode(failure.String())
			if resume {
				switch code {
				case "invalid", "incomplete":
					return errors.New("Could not verify the saved data or files in the original repository.")
				case "network", "http-401", "http-403", "http-507", "lock", "local-space":
					return streamFailure(code)
				default:
					return errors.New("Upload interrupted. Check the cloud connection and available storage.")
				}
			}
			return streamFailure(code)
		}
		if !snapshotID.MatchString(result.Snapshot) || result.Bytes == 0 {
			return errors.New("Could not confirm the new recovery point. Refresh before retrying.")
		}
		return nil
	})
	return result, err
}

func (s *server) export(ctx context.Context, st state, id string) error {
	if !snapshotID.MatchString(id) || !slices.ContainsFunc(st.Snapshots, func(v snapshot) bool { return v.ID == id }) {
		return errors.New("Select a recovery point in this repository.")
	}
	tmp, err := os.MkdirTemp(s.exports, ".restoring-")
	if err != nil {
		return errors.New("Cannot write to the export volume.")
	}
	defer os.RemoveAll(tmp)
	err = s.storage(ctx, st, func(env []string) error {
		if privateCommand(ctx, env, "restic", "--no-cache", "restore", id, "--verify", "--target", tmp).Run() != nil {
			return errors.New("Restore or verification failed. Check free space on the export volume.")
		}
		return nil
	})
	if err != nil {
		return err
	}
	backup := filepath.Join(tmp, "ready/MobileSync/Backup")
	if err = filepath.WalkDir(tmp, func(_ string, e fs.DirEntry, err error) error {
		if err != nil || (!e.IsDir() && !e.Type().IsRegular()) {
			return errors.New("Invalid entry")
		}
		return nil
	}); err != nil {
		return errors.New("Unexpected files in the restored backup.")
	}
	entries, err := os.ReadDir(backup)
	if err != nil || len(entries) != 1 || !entries[0].IsDir() || !validID.MatchString(entries[0].Name()) {
		return errors.New("Invalid Apple backup layout.")
	}
	for _, file := range []string{"Info.plist", "Manifest.plist", "Status.plist", "Manifest.db"} {
		entry, err := os.Stat(filepath.Join(backup, entries[0].Name(), file))
		if err != nil || !entry.Mode().IsRegular() || entry.Size() == 0 {
			return fmt.Errorf("Missing %s in the restored backup.", file)
		}
	}
	if err = os.Rename(filepath.Join(tmp, "ready"), filepath.Join(s.exports, id)); err != nil {
		return errors.New("Could not save the export. Check for an existing copy.")
	}
	return nil
}

package main

import (
	"context"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata"
)

//go:embed web
var assets embed.FS

func main() {
	syscall.Umask(0077)
	dir, exports := "/data", "/exports"
	var embedded, desktop bool
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "embedded", "desktop", "managed", "open":
			if os.Args[1] == "desktop" {
				installed, err := desktopInstalled()
				if err != nil {
					log.Fatal(err)
				}
				if installed {
					log.Fatal(syscall.Exec(desktopApp, []string{desktopApp, "--device-service"}, os.Environ()))
				}
			}
			embedded = os.Args[1] == "embedded"
			desktop = !embedded
			if embedded {
				dir = os.Getenv("FUTO_DEVICE_DIR")
			} else {
				var err error
				dir, err = desktopDirectory()
				if err != nil {
					log.Fatal(err)
				}
				exe, err := os.Executable()
				if err != nil {
					log.Fatal(err)
				}
				helpers = filepath.Dir(exe)
			}
			exports = filepath.Join(dir, "exports")
			if privateDirectory(dir) != nil || privateDirectory(exports) != nil {
				log.Fatal("Cannot open private device storage.")
			}
			if os.Args[1] == "open" {
				if err := openDesktop(dir); err != nil {
					log.Fatal(err)
				}
				return
			}
		case "health":
			c := http.Client{Timeout: 3 * time.Second}
			res, err := c.Get("http://127.0.0.1:8765/health")
			if err != nil || res.StatusCode != 200 {
				os.Exit(1)
			}
			res.Body.Close()
			return
		case "link":
			token := randomHex(32)
			if writePrivate(filepath.Join(dir, "invite"), []byte(token)) != nil {
				log.Fatal("Cannot save dashboard link.")
			}
			port := os.Getenv("FUTO_PORT")
			if port == "" {
				port = "8765"
			}
			fmt.Printf("http://127.0.0.1:%s/#%s\n", port, token)
			return
		default:
			os.Exit(2)
		}
	}
	lock, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil || syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		log.Fatal("Cannot lock data volume. Check permissions and other instances.")
	}
	defer lock.Close()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	s := &server{managed: embedded || len(os.Args) > 1 && os.Args[1] == "managed", dir: dir, exports: exports, embedded: embedded, desktop: desktop, cloud: cloud{root: apiRoot, client: &http.Client{Timeout: 25 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, tool: runProgram}
	s.storage = s.cloud.withProxy
	s.vault, err = s.openCredentialStore()
	if err != nil {
		log.Fatal("Cannot open the device credential store. Check its location and permissions.")
	}
	if err = s.load(); err != nil {
		log.Fatal("Cannot read server state. Check the data volume and its matching device key directory.")
	}
	if embedded {
		_ = os.Remove(filepath.Join(dir, "dashboard.sock"))
	}
	listener, err := s.listen()
	if err != nil {
		log.Fatal(err)
	}
	if desktop {
		defer os.Remove(filepath.Join(dir, "port"))
	}
	if s.managed {
		go s.watchAccount(ctx, os.Stdin, stop)
	}
	go s.monitor(ctx)
	web := &http.Server{Handler: s.routes(ctx), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 45 * time.Second, MaxHeaderBytes: 16384}
	go func() {
		if err := web.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Print("Dashboard stopped")
			stop()
		}
	}()
	if desktop {
		closeControl, err := s.desktopControl(ctx, stop)
		if err != nil {
			log.Fatal(err)
		}
		defer closeControl()
		if err := notifyDesktop(); err != nil {
			log.Fatal(err)
		}
	}
	log.Print("Device backups ready.")
	<-ctx.Done()
	closing, cancel := context.WithTimeout(context.Background(), 24*time.Second)
	defer cancel()
	_ = web.Shutdown(closing)
	s.mu.Lock()
	done := s.done
	s.mu.Unlock()
	if done != nil {
		select {
		case <-done:
		case <-closing.Done():
		}
	}
}
func (s *server) redeem(code string) string {
	if !snapshotID.MatchString(code) {
		return ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	path := filepath.Join(s.dir, "invite")
	info, err := os.Stat(path)
	if err != nil || time.Since(info.ModTime()) > 5*time.Minute {
		return ""
	}
	saved, err := os.ReadFile(path)
	if err != nil || subtle.ConstantTimeCompare(saved, []byte(code)) != 1 || os.Remove(path) != nil {
		return ""
	}
	if s.sessions == nil {
		s.sessions = map[string]time.Time{}
	}
	for k, expiry := range s.sessions {
		if time.Now().After(expiry) {
			delete(s.sessions, k)
		}
	}
	token := randomHex(32)
	s.sessions[token] = time.Now().Add(12 * time.Hour)
	return token
}
func (s *server) routes(ctx context.Context) http.Handler {
	root, _ := fs.Sub(assets, "web")
	static := http.FileServerFS(root)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")
		if s.embedded {
			w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'; object-src 'none'")
		}
		host, _, _ := net.SplitHostPort(r.Host)
		if host != "127.0.0.1" && host != "localhost" && host != "::1" {
			http.Error(w, "Local access only", 403)
			return
		}
		if r.URL.Path == "/health" {
			w.WriteHeader(200)
			return
		}
		if r.URL.Path == "/download" {
			s.download(w, r)
			return
		}
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			static.ServeHTTP(w, r)
			return
		}
		if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" || r.Header.Get("X-Futo-Devices") != "1" {
			http.Error(w, "Expected a dashboard request", 400)
			return
		}
		if from := r.Header.Get("Origin"); from != "" && from != "http://"+r.Host && from != "https://"+r.Host {
			http.Error(w, "Invalid origin", 403)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		encode := func(data any) { _ = json.NewEncoder(w).Encode(data) }
		input := request{hostOwner: r.Header.Get("X-Futo-Device-Owner")}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&input); err != nil {
			http.Error(w, "Invalid request", 400)
			return
		}
		if !s.embedded && r.URL.Path == "/api/unlock" {
			token := s.redeem(input.Key)
			if token == "" {
				http.Error(w, "Link expired", 401)
				return
			}
			encode(map[string]string{"session": token})
			return
		}
		token, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		s.mu.Lock()
		ok := time.Now().Before(s.sessions[token])
		s.mu.Unlock()
		if !s.embedded && !ok {
			http.Error(w, "Sign in again", 401)
			return
		}
		switch r.URL.Path {
		case "/api/lock":
			s.mu.Lock()
			delete(s.sessions, token)
			s.mu.Unlock()
			encode(true)
		case "/api/state":
			s.mu.Lock()
			if !s.matchesHost(input.hostOwner) {
				s.mu.Unlock()
				http.Error(w, "Updating the FUTO account. Try again shortly.", 503)
				return
			}
			result := s.statusLocked()
			s.mu.Unlock()
			encode(result)
		case "/api/action":
			if input.Action == "cancel" {
				s.mu.Lock()
				if s.matchesHost(input.hostOwner) && s.cancel != nil && s.active.ID == input.Job {
					s.active.UserCancelled = true
					s.cancel()
				}
				s.mu.Unlock()
			} else if err := s.start(ctx, input, false); err != nil {
				w.WriteHeader(http.StatusConflict)
				encode(map[string]string{"error": err.Error()})
				return
			}
			encode(true)
		default:
			http.NotFound(w, r)
		}
	})
}
func (s *server) status() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.statusLocked()
}
func (s *server) statusLocked() map[string]any {
	destinations := map[string]repository{}
	conflicts := map[string]bool{}
	unlocked := map[string]bool{}
	for _, r := range s.data.Account.Repositories {
		if _, password := s.data.credentials(r.ID); password != "" {
			unlocked[r.ID] = true
		}
	}
	devices := []device{}
	for _, d := range s.data.Devices {
		if repo, conflict := s.data.Account.forDevice(d.ID); conflict {
			conflicts[d.ID] = true
		} else if repo.ID != "" {
			destinations[d.ID] = repo
		}
		if d.LastRepo != s.data.destination(d.ID) {
			d.LastSuccess = time.Time{}
		}
		devices = append(devices, d)
	}
	slices.SortFunc(devices, func(a, b device) int {
		if (a.Transport == "") != (b.Transport == "") {
			if a.Transport == "" {
				return 1
			}
			return -1
		}
		return strings.Compare(a.Name+a.ID, b.Name+b.ID)
	})
	var active *job
	if s.active != nil {
		j := *s.active
		active = &j
	}
	exports := map[string]bool{}
	for _, p := range s.data.Snapshots {
		if snapshotID.MatchString(p.ID) {
			if info, err := os.Stat(filepath.Join(s.exports, p.ID)); err == nil && info.IsDir() {
				exports[p.ID] = true
			}
		}
	}
	a := s.data.Account
	snaps := s.data.Snapshots
	history, uploads := s.data.History, s.data.Uploads
	if s.managed {
		if s.data.Token == "" {
			a, snaps, destinations, conflicts, exports = account{}, nil, nil, nil, nil
		}
		available := make(map[string]bool)
		for _, repo := range a.Repositories {
			available[repo.ID] = true
		}
		uploads = slices.DeleteFunc(slices.Clone(uploads), func(u upload) bool { return !available[u.Repository] })
		history = slices.DeleteFunc(slices.Clone(history), func(e event) bool { return !available[e.Repository] })
		for i := range devices {
			d := &devices[i]
			if !available[d.Destination] {
				d.Schedule, d.Destination, d.LastAttempt = "", "", ""
			}
			if !available[d.LastRepo] {
				d.LastRepo, d.LastSuccess = "", time.Time{}
			}
		}
	}
	return map[string]any{"managed": s.managed, "destinations": destinations, "conflicts": conflicts, "unlocked": unlocked, "desktop": s.desktop, "exportPath": s.exports, "cache": s.cacheStatus(s.data), "uploads": uploads, "devices": devices, "account": a, "signedIn": s.data.Token != "", "history": history, "active": active, "warning": s.warning, "message": s.message, "snapshots": snaps, "exports": exports, "zone": time.Local.String(), "scanError": s.scanError, "lastScan": s.lastScan}
}

package main

import (
	"bytes"
	"context"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"
)

const apiRoot = "https://backups.futo.cloud/api"
const prefix = "FUTO Devices "

type repository struct {
	ID   string
	Name string
}
type account struct {
	ID           string
	Email        string
	Repositories []repository
	Selected     repository
}

type cloud struct {
	limits *transferControl
	root   string
	client *http.Client
}

func randomHex(size int) string {
	buf := make([]byte, size)
	rand.Read(buf)
	return hex.EncodeToString(buf)
}

func normalized(input string) string {
	return strings.ToLower(strings.Map(func(c rune) rune {
		if unicode.IsSpace(c) || c == '-' {
			return -1
		}
		return c
	}, input))
}

func repoPassword(key, id string) (string, error) {
	raw, err := hex.DecodeString(normalized(key))
	if err != nil || len(raw) != 32 || id == "" {
		return "", errors.New("Enter all 64 characters of the FUTO recovery key.")
	}
	password, err := hkdf.Key(sha256.New, raw, make([]byte, 32), "repository-"+id, 32)
	if err != nil {
		return "", errors.New("Could not prepare the repository key.")
	}
	return hex.EncodeToString(password), nil
}

func (c cloud) call(ctx context.Context, token, method, path string, payload, out any) error {
	var input io.Reader
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		input = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.root+"/"+path, input)
	if err != nil {
		return err
	}
	if token != "" {
		req.AddCookie(&http.Cookie{Name: "yucca-access-token", Value: token})
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.client.Do(req)
	if err != nil {
		return errors.New("Cannot reach FUTO Cloud. Check the server connection.")
	}
	defer res.Body.Close()
	if res.StatusCode == 401 || res.StatusCode == 403 {
		return errors.New("Access denied. Check your FUTO account and sign in again.")
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return errors.New("FUTO Cloud returned " + res.Status + ".")
	}
	if out != nil && json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(out) != nil {
		return errors.New("FUTO Cloud returned an unexpected response.")
	}
	return nil
}

func (c cloud) load(ctx context.Context, token string) (account, error) {
	var a account
	if err := c.call(ctx, token, "GET", "auth", nil, &a); err != nil {
		return account{}, err
	}
	var listing struct{ Repositories []repository }
	if err := c.call(ctx, token, "GET", "repository", nil, &listing); err != nil {
		return account{}, err
	}
	for _, r := range listing.Repositories {
		if r.ID != "" && strings.HasPrefix(r.Name, prefix) {
			a.Repositories = append(a.Repositories, r)
		}
	}
	return a, nil
}

func (s *server) login(ctx context.Context) error {
	var auth struct {
		DeviceCode, UserCode, VerificationURI, VerificationURIComplete string
		ExpiresIn, Interval                                            int
	}
	if err := s.cloud.call(ctx, "", "POST", "auth/oidc/device/authorize", nil, &auth); err != nil {
		return err
	}
	target := auth.VerificationURIComplete
	if target == "" {
		target = auth.VerificationURI
	}
	u, err := url.Parse(target)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || auth.UserCode == "" || auth.DeviceCode == "" || auth.ExpiresIn <= 0 {
		return errors.New("The sign-in link is invalid.")
	}
	s.progress(func(j *job) {
		j.URL = target
		j.Code = auth.UserCode
		j.Phase = "Confirm the matching code in your browser"
	})
	interval := auth.Interval
	if interval < 1 {
		interval = 5
	}
	ctx, stop := context.WithTimeout(ctx, time.Duration(min(auth.ExpiresIn, 1800))*time.Second)
	defer stop()
	for {
		select {
		case <-ctx.Done():
			return errors.New("Sign-in expired. Please try again.")
		case <-time.After(time.Duration(interval) * time.Second):
		}
		var reply struct{ Status, AccessToken string }
		request := map[string]string{"connectionType": "linux", "connectionName": "FUTO Devices server", "deviceCode": auth.DeviceCode}
		if err := s.cloud.call(ctx, "", "POST", "auth/oidc/device/token", request, &reply); err != nil {
			return err
		}
		switch reply.Status {
		case "PENDING":
			continue
		case "SLOW_DOWN":
			interval += 5
			continue
		case "SUCCESS":
			if reply.AccessToken == "" {
				return errors.New("Sign-in returned no connection.")
			}
			a, err := s.cloud.load(ctx, reply.AccessToken)
			if err != nil {
				return err
			}
			return s.change(func(st *state) { st.reconnect(a, reply.AccessToken) })
		default:
			return errors.New("Sign-in was declined or expired.")
		}
	}
}

func (s *server) refresh(ctx context.Context, st state) error {
	a, err := s.cloud.load(ctx, st.Token)
	if err != nil {
		return err
	}
	if err := s.change(func(n *state) { n.reconnect(a, st.Token) }); err != nil {
		return err
	}
	st.reconnect(a, st.Token)
	if st.Account.Selected.ID != "" {
		return s.list(ctx, st)
	}
	return nil
}

func (s *server) selectRepo(ctx context.Context, st state, r request) error {
	var selected repository
	create := r.Action == "create"
	if create {
		if normalized(r.Key) != normalized(r.Confirm) || len(normalized(r.Key)) != 64 {
			return errors.New("Confirm the saved recovery key before creating a repository.")
		}
		if _, err := repoPassword(r.Key, "check"); err != nil {
			return err
		}
		var response struct{ Repository repository }
		fresh, err := s.cloud.load(ctx, st.Token)
		if err != nil {
			return err
		}
		if fresh.ID == "" || fresh.ID != st.Account.ID {
			return errors.New("Refresh the FUTO account before creating a repository.")
		}
		if found, conflict := fresh.forDevice(r.Device); conflict || found.ID != "" {
			if err := s.change(func(n *state) { n.reconnect(fresh, st.Token) }); err != nil {
				return err
			}
			return errors.New("This device already has a repository. Open it with the saved key.")
		}
		name := deviceRepositoryName(fresh.ID, r.Device)
		if err := s.cloud.call(ctx, st.Token, "POST", "repository", map[string]any{"name": name, "worm": false}, &response); err != nil {
			return err
		}
		selected = response.Repository
		if selected.ID == "" || selected.Name != name {
			return errors.New("Could not confirm the new repository. Refresh before retrying.")
		}
	} else {
		for _, item := range st.Account.Repositories {
			if item.ID == r.Repo {
				selected = item
			}
		}
		if selected.ID == "" {
			return errors.New("Select a FUTO Devices repository.")
		}
	}
	_, password := st.credentials(selected.ID)
	if create || r.Key != "" || password == "" {
		derived, err := repoPassword(r.Key, selected.ID)
		if err != nil {
			return err
		}
		password = derived
	}
	st.Account.Selected = selected
	st.Password = password
	if create {
		if err := s.change(func(n *state) {
			n.Account.Repositories = append(n.Account.Repositories, selected)
			if n.Initializing == nil {
				n.Initializing = make(map[string][32]byte)
			}
			n.Initializing[selected.ID] = sha256.Sum256([]byte(password))
		}); err != nil {
			return err
		}
	}
	expected, pending := st.Initializing[selected.ID]
	retry := pending && expected == sha256.Sum256([]byte(password))
	snaps, err := s.readSnapshots(ctx, st, create || retry)
	if err != nil {
		return err
	}
	return s.change(func(n *state) {
		delete(n.Initializing, selected.ID)
		n.remember(selected, password)
		n.Snapshots = snaps
	})
}

package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"strings"
	"time"
)

type hostSession struct {
	Token, Root, Owner string
	Limits             *transferOptions
}

func (s *server) watchAccount(ctx context.Context, input io.Reader, stop context.CancelFunc) {
	defer stop()
	updates := make(chan hostSession)
	go func() {
		defer close(updates)
		decoder := json.NewDecoder(input)
		for {
			var session hostSession
			if decoder.Decode(&session) != nil {
				return
			}
			select {
			case updates <- session:
			case <-ctx.Done():
				return
			}
		}
	}()
	var current *hostSession
	var retry <-chan time.Time
	var result chan error
	var cancel context.CancelFunc
	delay := time.Second
	start := func(session hostSession) {
		attempt, release := context.WithCancel(ctx)
		cancel = release
		done := make(chan error, 1)
		result = done
		go func() { done <- s.setHostSession(attempt, session) }()
	}
	interrupt := func() {
		if result != nil {
			cancel()
			<-result
			result = nil
		}
	}
	defer interrupt()
	for {
		select {
		case <-ctx.Done():
			return
		case update, ok := <-updates:
			if !ok {
				return
			}
			if update.Limits != nil {
				s.limits.update(*update.Limits)
				continue
			}
			if current != nil && *current == update {
				continue
			}
			interrupt()
			current = &update
			retry = nil
			delay = time.Second
			start(update)
		case err := <-result:
			cancel()
			result = nil
			if err != nil {
				retry = time.After(delay)
				delay = min(delay*2, time.Minute)
			}
		case <-retry:
			retry = nil
			start(*current)
		}
	}
}

func (s *server) setHostSession(ctx context.Context, session hostSession) error {
	s.mu.Lock()
	s.switching = true
	s.data.Token = ""
	if s.active != nil {
		if s.active.Action != "scan" {
			s.cancel()
		}
		done := s.done
		s.mu.Unlock()
		select {
		case <-done:
		case <-ctx.Done():
			return ctx.Err()
		}
		s.mu.Lock()
		s.data.Token = ""
	}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.switching = false
		s.mu.Unlock()
	}()
	if session.Token == "" {
		return s.change(func(n *state) {
			n.Account = account{}
			n.Snapshots, n.Unlocked, n.Password = nil, nil, ""
		})
	}
	root, err := url.Parse(session.Root)
	if err != nil || root.Hostname() == "" || root.User != nil || root.RawQuery != "" || root.Fragment != "" ||
		(root.Scheme != "https" && !(root.Scheme == "http" && (root.Hostname() == "127.0.0.1" || root.Hostname() == "localhost" || root.Hostname() == "::1"))) {
		return errors.New("invalid host cloud endpoint")
	}
	c := cloud{root: strings.TrimRight(session.Root, "/"), client: s.cloud.client, limits: &s.limits}
	lookup, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	a, err := c.load(lookup, session.Token)
	if err != nil || a.ID == "" || session.Owner != "" && a.ID != session.Owner {
		s.mu.Lock()
		s.warning = "Could not confirm the FUTO Backups account. Check the connection or sign in again in the app."
		s.mu.Unlock()
		return errors.New("could not confirm the host account")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cloud, s.storage = c, c.withProxy
	s.warning = ""
	return s.changeLocked(func(n *state) { n.reconnect(a, session.Token) })
}

func (s *server) matchesHost(owner string) bool {
	return !s.embedded || !s.managed || s.data.Token == "" || owner == s.data.Account.ID
}

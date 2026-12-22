package main

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

func deviceRepositoryName(owner, id string) string {
	sum := sha256.Sum256([]byte(owner + "/" + strings.ToLower(id)))
	return prefix + "v1-" + hex.EncodeToString(sum[:16])
}

func (a account) forDevice(id string) (repository, bool) {
	name := deviceRepositoryName(a.ID, id)
	var found repository
	for _, r := range a.Repositories {
		if r.Name == name {
			if found.ID != "" {
				return repository{}, true
			}
			found = r
		}
	}
	return found, false
}

func (st state) credentials(id string) (repository, string) {
	if st.Token == "" || id == "" {
		return repository{}, ""
	}
	if st.Account.Selected.ID == id && st.Password != "" {
		return st.Account.Selected, st.Password
	}
	for _, r := range st.Account.Repositories {
		if r.ID == id {
			return r, st.Unlocked[id]
		}
	}
	return repository{}, ""
}

func (st state) destination(id string) string {
	r, conflict := st.Account.forDevice(id)
	if conflict || r.ID == "" {
		return ""
	}
	if _, password := st.credentials(r.ID); password != "" {
		return r.ID
	}
	return ""
}

func (st *state) remember(repo repository, password string) {
	if st.Unlocked == nil {
		st.Unlocked = make(map[string]string)
	}
	if st.Account.Selected.ID != "" && st.Password != "" {
		st.Unlocked[st.Account.Selected.ID] = st.Password
	}
	st.Unlocked[repo.ID] = password
	st.Account.Selected, st.Password = repo, password
}

func (st *state) reconnect(a account, token string) {
	if st.Account.ID != "" && st.Account.ID != a.ID {
		st.Unlocked = nil
		st.Password = ""
		st.Snapshots = nil
	}
	for _, r := range a.Repositories {
		if r.ID == st.Account.Selected.ID && st.Password != "" {
			a.Selected = r
		}
	}
	if a.Selected.ID == "" {
		st.Password = ""
		st.Snapshots = nil
	}
	st.Account, st.Token = a, token
}

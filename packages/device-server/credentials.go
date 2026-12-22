package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall"
)

type credentials struct {
	Token, Password string
	Unlocked        map[string]string
}

type storedState struct {
	state
	Credentials []byte `json:",omitempty"`
}

func (s *server) openCredentialStore() (cipher.AEAD, error) {
	if !s.desktop && !s.embedded {
		return credentialStore("/var/lib/futo-device-keys")
	}
	if s.embedded {
		if dir := os.Getenv("FUTO_DEVICE_KEY_DIR"); dir != "" {
			return credentialStore(dir)
		}
	}
	config, err := os.UserConfigDir()
	if err != nil {
		return nil, err
	}
	return credentialStore(filepath.Join(config, "futo-backups", "device-keys"))
}

func credentialStore(dir string) (cipher.AEAD, error) {
	if err := privateDirectory(dir); err != nil {
		return nil, err
	}
	lock, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "credentials.key")
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if os.IsNotExist(err) {
		key := make([]byte, 32)
		rand.Read(key)
		if err := writePrivate(path, key); err != nil {
			return nil, err
		}
		file, err = os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() != 32 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return nil, errors.New("invalid credential store")
	}
	key := make([]byte, 32)
	if _, err := file.ReadAt(key, 0); err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func (st state) credentialContext() []byte {
	return []byte("futo-device-credentials-v1\x00" + st.Account.ID + "\x00" + st.Account.Selected.ID)
}

func (s *server) saveState(st state) error {
	saved := storedState{state: st}
	saved.Token, saved.Password, saved.Unlocked = "", "", nil
	if s.managed {
		st.Token = ""
	}
	if st.Token != "" || st.Password != "" || len(st.Unlocked) > 0 {
		if s.vault == nil {
			return errors.New("credential store unavailable")
		}
		payload, err := json.Marshal(credentials{st.Token, st.Password, st.Unlocked})
		if err != nil {
			return err
		}
		saved.Credentials = s.vault.Seal(nil, nil, payload, st.credentialContext())
	}
	raw, err := json.Marshal(saved)
	if err != nil {
		return err
	}
	return writePrivate(filepath.Join(s.dir, "state.json"), raw)
}

func (s *server) decodeState(raw []byte) error {
	var saved storedState
	if err := json.Unmarshal(raw, &saved); err != nil {
		return err
	}
	legacy := saved.Token != "" || saved.Password != "" || saved.Unlocked != nil
	if len(saved.Credentials) > 0 {
		if s.vault == nil || len(saved.Credentials) < s.vault.Overhead() {
			return errors.New("invalid credential store")
		}
		plain, err := s.vault.Open(nil, nil, saved.Credentials, saved.credentialContext())
		if err != nil {
			return errors.New("could not open stored credentials")
		}
		var secrets credentials
		if err = json.Unmarshal(plain, &secrets); err != nil {
			return err
		}
		saved.Token, saved.Password, saved.Unlocked = secrets.Token, secrets.Password, secrets.Unlocked
	}
	if s.managed {
		saved.Token = ""
	}
	if legacy {
		if err := s.saveState(saved.state); err != nil {
			return err
		}
	}
	s.data = saved.state
	return nil
}

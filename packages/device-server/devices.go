package main

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
)

var validID = regexp.MustCompile("^(?:[a-fA-F0-9]{8}-[a-fA-F0-9]{16}|[a-fA-F0-9]{40})$")
var clockTime = regexp.MustCompile("^([01][0-9]|2[0-3]):[0-5][0-9]$")

type device struct {
	LastRepo                                                string
	ID, Name, Transport, Schedule, Destination, LastAttempt string
	Paired                                                  bool
	Encryption, Wireless                                    int
	LastSuccess                                             time.Time
}
type runner func(context.Context, []string, string, ...string) (string, error)

func runProgram(ctx context.Context, env []string, tool string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	out, err := privateCommand(ctx, env, tool, args...).Output()
	return strings.TrimSpace(string(out)), err
}
func (d device) args(args ...string) []string {
	a := []string{"-u", d.ID}
	if d.Transport == "wifi" {
		a = append([]string{"-n"}, a...)
	}
	return append(a, args...)
}

func (s *server) scan(ctx context.Context, st state) error {
	visible := map[string]device{}
	for _, link := range []struct{ kind, flag string }{{"usb", "-l"}, {"wifi", "-n"}} {
		listing, err := s.tool(ctx, nil, "idevice_id", link.flag)
		if err != nil {
			if s.embedded {
				return errors.New("USB discovery unavailable. Mount the host usbmuxd socket at /var/run/usbmuxd and check its permissions.")
			}
			if s.desktop {
				return errors.New("USB discovery unavailable. Install or start usbmuxd, then reconnect your device.")
			}
			return errors.New("Discovery unavailable. Check that the discovery container is running.")
		}
		for _, id := range strings.Fields(listing) {
			if !validID.MatchString(id) {
				continue
			}
			key := strings.ToLower(id)
			if _, found := visible[key]; found {
				continue
			}
			d, ok := st.Devices[key]
			if !ok {
				d = device{ID: id, Name: "Apple device · " + id[len(id)-4:], Encryption: -1, Wireless: -1}
			}
			d.Transport = link.kind
			if !ok || !d.Paired || st.Devices[key].Transport == "" {
				if name, err := s.tool(ctx, nil, "ideviceinfo", d.args("-s", "-k", "DeviceName")...); err == nil && name != "" {
					d.Name = cleanName(name)
				}
			}
			visible[key] = d
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	for id, d := range st.Devices {
		if _, ok := visible[id]; !ok && d.Paired {
			d.Transport = ""
			visible[id] = d
		}
	}
	return s.change(func(n *state) { n.Devices = visible })
}
func cleanName(name string) string {
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, name)
	runes := []rune(name)
	return string(runes[:min(len(runes), 80)])
}

func (s *server) inspect(ctx context.Context, d device, option string) (device, error) {
	if _, err := s.tool(ctx, nil, "idevicepair", d.args("validate")...); err != nil {
		return d, errors.New("Unlock the device, connect it over USB and approve Trust on the device.")
	}
	b, err := s.tool(ctx, nil, "device-options", d.ID, d.Transport, option)
	if err != nil {
		return d, errors.New("Could not confirm the device settings. Unlock it and try again.")
	}
	if _, err := fmt.Sscan(b, &d.Encryption, &d.Wireless); err != nil {
		return d, errors.New("Unexpected device status.")
	}
	d.Paired = true
	return d, s.change(func(n *state) { n.Devices[strings.ToLower(d.ID)] = d })
}

func (s *server) setup(ctx context.Context, d device, r request) error {
	if d.Transport != "usb" {
		return errors.New("Connect the unlocked device by USB first.")
	}
	option := "status"
	switch r.Action {
	case "pair":
		if _, err := s.tool(ctx, nil, "idevicepair", d.args("validate")...); err != nil {
			s.progress(func(j *job) { j.Phase = "Tap Trust on the unlocked device, then enter its passcode" })
			if _, err = s.tool(ctx, nil, "idevicepair", d.args("pair")...); err != nil {
				for i := 0; i < 20; i++ {
					select {
					case <-ctx.Done():
						return ctx.Err()
					case <-time.After(2 * time.Second):
					}
					if _, err = s.tool(ctx, nil, "idevicepair", d.args("validate")...); err == nil {
						break
					}
				}
				if err != nil {
					return errors.New("Trust is pending. Approve it on the device, then choose Pair again.")
				}
			}
		}
	case "wifi":
		if !d.Paired {
			return errors.New("Pair the device first.")
		}
		option = "enable-wifi"
	case "encrypt":
		if !d.Paired || r.Key == "" || r.Key != r.Confirm || strings.ContainsRune(r.Key, 0) {
			return errors.New("Confirm your saved Apple backup password.")
		}
		current, err := s.inspect(ctx, d, "status")
		if err != nil {
			return err
		}
		if current.Encryption != 0 {
			return errors.New("Encryption is already enabled or its status could not be confirmed.")
		}
		s.progress(func(j *job) { j.Phase = "Approve encrypted backups on the device" })
		cmd := privateCommand(ctx, []string{"BACKUP_PASSWORD=" + r.Key}, "idevicebackup2", d.args("encryption", "on")...)
		if cmd.Run() != nil {
			return errors.New("Could not enable encryption. Check the device prompt and refresh its status.")
		}
	}
	current, err := s.inspect(ctx, d, option)
	if err != nil {
		return err
	}
	if option == "enable-wifi" && current.Wireless != 1 {
		return errors.New("The device did not confirm Wi-Fi sync.")
	}
	if r.Action == "encrypt" && current.Encryption != 1 {
		return errors.New("The device did not confirm Apple backup encryption.")
	}
	return nil
}

func due(st state, now time.Time) string {
	if st.Token == "" {
		return ""
	}
	var ids []string
	for _, d := range st.Devices {
		if st.waiting(d.ID) || d.Transport == "" || !d.Paired || d.Destination == "" || d.Destination != st.destination(d.ID) || !clockTime.MatchString(d.Schedule) {
			continue
		}
		if d.Schedule <= now.Format("15:04") && d.LastAttempt != now.Format(time.DateOnly) && (d.LastRepo != d.Destination || d.LastSuccess.In(now.Location()).Format("2006-01-02 15:04") < now.Format(time.DateOnly)+" "+d.Schedule) {
			ids = append(ids, d.ID)
		}
	}
	slices.Sort(ids)
	if len(ids) == 0 {
		return ""
	}
	return ids[0]
}

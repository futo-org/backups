package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/binary"
	"errors"
	"io"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

type rawRead func([]byte) (int, error)

func (read rawRead) Read(p []byte) (int, error) { return read(p) }

func TestFilenameIdle(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		data := bytes.NewBuffer(binary.BigEndian.AppendUint32(nil, 4))
		data.WriteString("file")
		calls := 0
		reader := rawRead(func(p []byte) (int, error) {
			calls++
			if calls <= 2 {
				return 0, io.ErrNoProgress
			}
			return data.Read(p)
		})
		if name, err := readName(t.Context(), reader); err != nil || name != "file" {
			t.Fatalf("idle then file: %q, %v", name, err)
		}
	})
}

func TestFilenameIdleIsBoundedAndCancellable(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		idle := rawRead(func([]byte) (int, error) { return 0, io.ErrNoProgress })
		ctx, cancel := context.WithCancel(t.Context())
		time.AfterFunc(time.Second, cancel)
		if _, err := readName(ctx, idle); !errors.Is(err, context.Canceled) {
			t.Fatal("cancel", err)
		}
		start := time.Now()
		if _, err := readName(t.Context(), idle); !errors.Is(err, disconnected) || time.Since(start) != 10*time.Minute {
			t.Fatal("timeout", err, time.Since(start))
		}
	})
}

func TestTruncatedFilenameFailsImmediately(t *testing.T) {
	for _, partial := range [][]byte{nil, {0, 0}, {0, 0, 0, 2, 'a'}} {
		reader := io.MultiReader(bytes.NewReader(partial), rawRead(func([]byte) (int, error) {
			if len(partial) == 0 {
				return 0, disconnected
			}
			return 0, io.ErrNoProgress
		}))
		if _, err := readName(t.Context(), reader); !errors.Is(err, disconnected) {
			t.Fatal("truncated name", err)
		}
	}
}

//go:embed apple_info.h
var appleInfo string

func TestAppleHelperDiagnosticsUseStderr(t *testing.T) {
	var source strings.Builder
	source.WriteString("#include <stdio.h>\n#define NP_SERVICE_NAME \"test\"\n#define lockdownd_strerror(code) \"test\"\nint main(void) {\n")
	for line := range strings.Lines(appleInfo) {
		if strings.Contains(line, "Couldn't establish sbservices connection") || strings.Contains(line, "ERROR: Could not start service") {
			source.WriteString(line)
		}
	}
	source.WriteString("puts(\"{}\");\n}\n")
	probe := filepath.Join(t.TempDir(), "diagnostics")
	build := exec.Command("cc", "-x", "c", "-o", probe, "-")
	build.Stdin = strings.NewReader(source.String())
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatal(err, string(output))
	}
	var warnings bytes.Buffer
	cmd := exec.Command(probe)
	cmd.Stderr = &warnings
	stdout, err := cmd.Output()
	if err != nil || string(stdout) != "{}\n" || !strings.Contains(warnings.String(), "sbservices") || !strings.Contains(warnings.String(), "Could not start service") {
		t.Fatal("unexpected helper output", err, string(stdout), warnings.String())
	}
}

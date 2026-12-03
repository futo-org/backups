package ipc

import (
	"context"
	"encoding/json"
	"io"
	"time"
)

const ProgressType = "progress"

type Traffic struct {
	UploadedBytes   int64 `json:"uploadedBytes"`
	DownloadedBytes int64 `json:"downloadedBytes"`
}

type Progress struct {
	Type          string             `json:"type"`
	UploadedBytes int64              `json:"uploadedBytes"`
	Repositories  map[string]Traffic `json:"repositories"`
}

// A write blocked on a parent that stopped reading holds only this goroutine; the ticker drops the ticks in
// between, so the next line carries the latest total instead of a backlog.
func ReportProgress(ctx context.Context, parent io.Writer, interval time.Duration, snapshot func() Progress) error {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	encoder := json.NewEncoder(parent)
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			progress := snapshot()
			progress.Type = ProgressType
			if err := encoder.Encode(progress); err != nil {
				return err
			}
		}
	}
}

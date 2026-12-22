package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"math"
	"path"
	"sort"
	"strings"
	"time"
)

type deviceLink interface {
	io.ReadWriter
	next(context.Context) ([]any, error)
	status(int, any) error
	close()
	info() []byte
}

func (c *captureState) serve(link deviceLink) error {
	if err := c.put(c.root+"/Info.plist", bytes.NewReader(link.info())); err != nil {
		return err
	}
	for {
		if err := c.ctx.Err(); err != nil {
			return err
		}
		msg, err := link.next(c.ctx)
		if err != nil {
			return err
		}
		if len(msg) == 0 {
			return incomplete
		}
		op, ok := msg[0].(string)
		if !ok || (len(msg) < 2 && op != "DLMessageGetFreeDiskSpace" && op != "DLMessagePurgeDiskSpace" && op != "DLMessageUploadFiles") {
			return invalid
		}
		code := 0
		var reply any = map[string]any{}
		switch op {
		case "DLMessageProcessMessage":
			response, _ := msg[1].(map[string]any)
			switch response["ErrorCode"] {
			case uint64(0), int64(0), int(0):
				return nil
			}
			return incomplete
		case "DLMessageUploadFiles":
			if err := c.receive(link); err != nil {
				return err
			}
		case "DLMessageDownloadFiles":
			paths, ok := msg[1].([]any)
			if !ok {
				return invalid
			}
			missing, err := c.send(link, paths)
			if err != nil {
				return err
			}
			if len(missing) > 0 {
				code = -13
				reply = missing
			}
		case "DLMessageGetFreeDiskSpace":
			reply = uint64(math.MaxInt64)
		case "DLMessagePurgeDiskSpace":
			code = -1
		case "DLMessageCreateDirectory", "DLContentsOfDirectory":
			s, _ := msg[1].(string)
			p, err := c.clean(s)
			if err != nil {
				return err
			}
			if op == "DLMessageCreateDirectory" {
				if err := c.mkdir(p); err != nil {
					return err
				}
			} else {
				items := map[string]any{}
				for k, f := range c.files {
					if path.Dir(k) != p {
						continue
					}
					kind := "DLFileTypeRegular"
					if f.dir {
						kind = "DLFileTypeDirectory"
					}
					items[path.Base(k)] = map[string]any{"DLFileType": kind, "DLFileSize": f.size, "DLFileModificationDate": f.modified}
				}
				reply = items
			}
		case "DLMessageMoveFiles", "DLMessageMoveItems":
			moves, ok := msg[1].(map[string]any)
			if !ok {
				return invalid
			}
			keys := make([]string, 0, len(moves))
			for k := range moves {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			for _, k := range keys {
				v, _ := moves[k].(string)
				src, err := c.clean(k)
				if err != nil {
					return err
				}
				dst, err := c.clean(v)
				if err != nil {
					return err
				}
				if err := c.move(src, dst, false); err != nil {
					return err
				}
			}
		case "DLMessageRemoveFiles", "DLMessageRemoveItems":
			items, ok := msg[1].([]any)
			if !ok {
				return invalid
			}
			for _, v := range items {
				s, _ := v.(string)
				p, err := c.clean(s)
				if err != nil || p == c.root {
					return invalid
				}
				c.remove(p)
			}
		case "DLMessageCopyItem":
			if len(msg) < 3 {
				return invalid
			}
			a, _ := msg[1].(string)
			b, _ := msg[2].(string)
			src, err := c.clean(a)
			if err != nil {
				return err
			}
			dst, err := c.clean(b)
			if err != nil {
				return err
			}
			if err := c.move(src, dst, true); err != nil {
				return err
			}
		default:
			return incomplete
		}
		if err := link.status(code, reply); err != nil {
			return err
		}
	}
}

func readSize(r io.Reader) (uint32, error) {
	var buf [4]byte
	if _, err := io.ReadFull(r, buf[:]); err != nil {
		return 0, disconnected
	}
	return binary.BigEndian.Uint32(buf[:]), nil
}
func readName(ctx context.Context, r io.Reader) (string, error) {
	var header [4]byte
	deadline := time.Now().Add(10 * time.Minute)
	for {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		if !time.Now().Before(deadline) {
			return "", disconnected
		}
		count, err := io.ReadFull(r, header[:])
		if err == nil {
			break
		}
		if count != 0 || err != io.ErrNoProgress {
			return "", disconnected
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
	n := binary.BigEndian.Uint32(header[:])
	if n > 4096 {
		return "", invalid
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return "", disconnected
	}
	return string(buf), nil
}

type fileReader struct {
	stream        io.Reader
	session       *captureState
	remaining     uint32
	hadData, done bool
}

func (r *fileReader) Read(p []byte) (int, error) {
	if r.done {
		return 0, io.EOF
	}
	for r.remaining == 0 {
		if err := r.session.ctx.Err(); err != nil {
			return 0, err
		}
		n, err := readSize(r.stream)
		if err != nil {
			return 0, err
		}
		if n == 0 {
			return 0, incomplete
		}
		var code [1]byte
		if _, err := io.ReadFull(r.stream, code[:]); err != nil {
			return 0, disconnected
		}
		switch code[0] {
		case 0, 0x0b:
			if code[0] == 0x0b && !r.hadData {
				return 0, incomplete
			}
			if n > 65536 {
				return 0, invalid
			}
			if _, err := io.CopyN(io.Discard, r.stream, int64(n-1)); err != nil {
				return 0, disconnected
			}
			r.done = true
			return 0, io.EOF
		case 0x0c:
			r.remaining = n - 1
			r.hadData = true
		default:
			return 0, invalid
		}
	}
	n, err := r.stream.Read(p[:min(len(p), int(r.remaining), 65536)])
	if err != nil || n == 0 {
		return n, disconnected
	}
	r.remaining -= uint32(n)
	c := r.session
	c.received += uint64(n)
	if time.Since(c.lastReport) > time.Second {
		c.lastReport = time.Now()
		report(map[string]uint64{"received": c.received, "added": c.stats.DataAdded})
	}
	return n, nil
}

func (c *captureState) receive(link io.Reader) error {
	for {
		devicePath, err := readName(c.ctx, link)
		if err != nil {
			return err
		}
		if devicePath == "" {
			return nil
		}
		dest, err := readName(c.ctx, link)
		if err != nil {
			return err
		}
		p, err := c.clean(dest)
		if err != nil {
			return err
		}
		reader := &fileReader{stream: link, session: c}
		if err := c.put(p, reader); err != nil {
			return err
		}
		if !reader.done {
			return incomplete
		}
	}
}

type sendWriter struct{ link io.Writer }

func (w sendWriter) Write(b []byte) (int, error) {
	written := 0
	for len(b) > 0 {
		length := min(len(b), 32768)
		if err := sendFrame(w.link, 0x0c, b[:length]); err != nil {
			return written, err
		}
		b = b[length:]
		written += length
	}
	return written, nil
}
func sendFrame(w io.Writer, code byte, data []byte) error {
	header := binary.BigEndian.AppendUint32(nil, uint32(len(data)+1))
	if _, err := w.Write(append(header, code)); err != nil {
		return err
	}
	if len(data) > 0 {
		_, err := w.Write(data)
		return err
	}
	return nil
}

func (c *captureState) send(link io.Writer, items []any) (map[string]any, error) {
	missing := map[string]any{}
	for _, v := range items {
		s, _ := v.(string)
		p, err := c.clean(s)
		if err != nil {
			return nil, err
		}
		if err := binary.Write(link, binary.BigEndian, uint32(len(s))); err != nil {
			return nil, err
		}
		if _, err := io.Copy(link, strings.NewReader(s)); err != nil {
			return nil, err
		}
		f := c.files[p]
		if f == nil || f.dir {
			missing[s] = map[string]any{"DLFileErrorCode": int64(-6), "DLFileErrorString": "No such file or directory"}
			if err := sendFrame(link, 6, []byte("No such file or directory")); err != nil {
				return nil, err
			}
			break
		}
		if err := c.writeTo(f, sendWriter{link}); err != nil {
			return nil, err
		}
		if err := sendFrame(link, 0, nil); err != nil {
			return nil, err
		}
	}
	return missing, binary.Write(link, binary.BigEndian, uint32(0))
}

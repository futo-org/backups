package main

// #cgo pkg-config: libimobiledevice-1.0 libimobiledevice-glue-1.0 libplist-2.0
// #include "bridge.h"
import "C"

import (
	"context"
	"howett.net/plist"
	"io"
	"time"
	"unsafe"
)

type mobileLink struct {
	link *C.DeviceLink
	data []byte
}

func connectDevice(id string, wifi, full bool) (deviceLink, error) {
	var name = C.CString(id)
	defer C.free(unsafe.Pointer(name))
	var raw *C.char
	var size C.uint32_t
	s := (*C.DeviceLink)(C.calloc(1, C.sizeof_DeviceLink))
	if s == nil {
		return nil, disconnected
	}
	flag := func(on bool) C.int {
		if on {
			return 1
		}
		return 0
	}
	code := C.start_device(s, name, flag(wifi), flag(full), &raw, &size)
	if raw != nil {
		defer C.plist_mem_free(unsafe.Pointer(raw))
	}
	if code != 0 || size > 128<<20 {
		C.disconnect_device(s)
		if code == -2 {
			return nil, unencrypted
		}
		return nil, disconnected
	}
	return &mobileLink{s, C.GoBytes(unsafe.Pointer(raw), C.int(size))}, nil
}

func (l *mobileLink) close()       { C.disconnect_device(l.link) }
func (l *mobileLink) info() []byte { return l.data }

func (l *mobileLink) next(ctx context.Context) ([]any, error) {
	deadline := time.Now().Add(10 * time.Minute)
	for ctx.Err() == nil && time.Now().Before(deadline) {
		var raw *C.char
		var size C.uint32_t
		code := C.receive_message(l.link, &raw, &size)
		if raw != nil {
			defer C.plist_mem_free(unsafe.Pointer(raw))
		}
		if code == C.MOBILEBACKUP2_E_RECEIVE_TIMEOUT {
			continue
		}
		if code != 0 || size == 0 || size > 128<<20 {
			return nil, disconnected
		}
		var message []any
		if _, err := plist.Unmarshal(C.GoBytes(unsafe.Pointer(raw), C.int(size)), &message); err != nil {
			return nil, invalid
		}
		return message, nil
	}
	return nil, disconnected
}

func (l *mobileLink) status(code int, obj any) error {
	raw, err := plist.Marshal(obj, plist.BinaryFormat)
	if err != nil || len(raw) == 0 {
		return invalid
	}
	if C.status_response(l.link, C.int(code), (*C.char)(unsafe.Pointer(&raw[0])), C.uint32_t(len(raw))) != 0 {
		return disconnected
	}
	return nil
}

func (l *mobileLink) Read(b []byte) (int, error) {
	if len(b) == 0 {
		return 0, nil
	}
	var n C.uint32_t
	code := C.mobilebackup2_receive_raw(l.link.client, (*C.char)(unsafe.Pointer(&b[0])), C.uint32_t(len(b)), &n)
	if code != C.MOBILEBACKUP2_E_SUCCESS {
		return 0, disconnected
	}
	if n == 0 {
		return 0, io.ErrNoProgress
	}
	return int(n), nil
}

func (l *mobileLink) Write(b []byte) (int, error) {
	if len(b) == 0 {
		return 0, nil
	}
	var n C.uint32_t
	code := C.mobilebackup2_send_raw(l.link.client, (*C.char)(unsafe.Pointer(&b[0])), C.uint32_t(len(b)), &n)
	if code != 0 || int(n) != len(b) {
		return int(n), disconnected
	}
	return int(n), nil
}

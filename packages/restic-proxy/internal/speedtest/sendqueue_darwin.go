package speedtest

import "golang.org/x/sys/unix"

func sendQueueBytes(socket uintptr, _ int64) (int64, error) {
	queued, err := unix.GetsockoptInt(int(socket), unix.SOL_SOCKET, unix.SO_NWRITE)
	return int64(queued), err
}

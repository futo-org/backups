package speedtest

import "golang.org/x/sys/unix"

func sendQueueBytes(socket uintptr, _ int64) (int64, error) {
	queued, err := unix.IoctlGetInt(int(socket), unix.SIOCOUTQ)
	return int64(queued), err
}

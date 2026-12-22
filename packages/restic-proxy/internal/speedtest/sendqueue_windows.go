package speedtest

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

const sioTcpInfo = windows.IOC_INOUT | windows.IOC_VENDOR | 39

type tcpInfoV0 struct {
	State             uint32
	Mss               uint32
	ConnectionTimeMs  uint64
	TimestampsEnabled bool
	RttUs             uint32
	MinRttUs          uint32
	BytesInFlight     uint32
	Cwnd              uint32
	SndWnd            uint32
	RcvWnd            uint32
	RcvBuf            uint32
	BytesOut          uint64
	BytesIn           uint64
	BytesReordered    uint32
	BytesRetrans      uint32
	FastRetrans       uint32
	DupAcksIn         uint32
	TimeoutEpisodes   uint32
	SynRetrans        uint8
}

func sendQueueBytes(socket uintptr, written int64) (int64, error) {
	var version, returned uint32
	var info tcpInfoV0
	err := windows.WSAIoctl(
		windows.Handle(socket), sioTcpInfo,
		(*byte)(unsafe.Pointer(&version)), uint32(unsafe.Sizeof(version)),
		(*byte)(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)),
		&returned, nil, 0,
	)
	if err != nil {
		return 0, err
	}

	// BytesOut counts retransmissions too, which would make a dead connection look like it still delivers.
	acknowledged := int64(info.BytesOut) - int64(info.BytesRetrans) - int64(info.BytesInFlight)
	return max(0, written-acknowledged), nil
}

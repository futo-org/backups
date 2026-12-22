package main

import (
	"os"
	"runtime"
	"strconv"
)

func transferConnections() int {
	value, err := strconv.Atoi(os.Getenv("FUTO_UPLOAD_CONNECTIONS"))
	if err != nil || value <= 0 {
		return min(16, runtime.GOMAXPROCS(0))
	}
	return min(value, 64)
}

func transferPackSize() uint {
	value, err := strconv.Atoi(os.Getenv("FUTO_PACK_SIZE_MIB"))
	if err != nil || value <= 0 {
		return 4 << 20
	}
	return uint(max(4, min(128, value))) << 20
}

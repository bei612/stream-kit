package handlers

import (
	"golang.org/x/sys/windows"
	"unsafe"
)

// PERFORMANCE_INFORMATION reports system-wide page counts, independent of
// this process's working set and per-process address space limits.
type performanceInfo struct {
	Size                                               uint32
	CommitTotal, CommitLimit, CommitPeak               uintptr
	PhysicalTotal, PhysicalAvailable, SystemCache      uintptr
	KernelTotal, KernelPaged, KernelNonpaged, PageSize uintptr
	Handles, Processes, Threads                        uint32
}

var getPerformanceInfo = windows.NewLazySystemDLL("psapi.dll").NewProc("GetPerformanceInfo")

func readHostMemory() *hostMemory {
	var p performanceInfo
	p.Size = uint32(unsafe.Sizeof(p))
	ok, _, _ := getPerformanceInfo.Call(uintptr(unsafe.Pointer(&p)), uintptr(p.Size))
	if ok == 0 || p.PageSize == 0 || p.CommitLimit == 0 {
		return nil
	}
	page := uint64(p.PageSize)
	return &hostMemory{Committed: uint64(p.CommitTotal) * page, Limit: uint64(p.CommitLimit) * page, Available: uint64(p.PhysicalAvailable) * page}
}

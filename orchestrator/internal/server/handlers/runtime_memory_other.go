//go:build !windows

package handlers

// Linux overcommit accounting does not share Windows commit semantics.
func readHostMemory() *hostMemory { return nil }

package handlers

import "github.com/gin-gonic/gin"

type hostMemory struct {
	Committed uint64 `json:"committed_bytes"`
	Limit     uint64 `json:"commit_limit_bytes"`
	Available uint64 `json:"physical_available_bytes"`
}

func (h *SystemHandler) RuntimeMemory(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	okResponse(c, gin.H{"memory": readHostMemory()})
}

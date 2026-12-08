package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stream-kit/orchestrator/internal/store"
)

func TestStreamAuditDistinguishesPendingStopAndManagementOpen(t *testing.T) {
	st, err := store.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	router := gin.New()
	router.Use(StreamRequestAudit(st, nil))
	router.POST("/api/v1/client-sessions/:session_id/connections/:connection_id/stop", func(c *gin.Context) {
		c.Status(http.StatusAccepted)
	})
	router.POST("/api/v1/apps/:app_id/launch", func(c *gin.Context) {
		c.AbortWithStatus(http.StatusUnauthorized)
	})
	for _, tc := range []struct {
		path, operation, message string
	}{
		{"/api/v1/client-sessions/a/connections/b/stop", "controller_stop", "HTTP 202 · 已受理，应用退出待确认"},
		{"/api/v1/apps/id/launch", "management_launch", "管理端打开 · 浏览器 · HTTP 401"},
	} {
		req := httptest.NewRequest(http.MethodPost, tc.path, nil)
		req.Header.Set("User-Agent", "Mozilla/5.0")
		router.ServeHTTP(httptest.NewRecorder(), req)
		records, err := st.QueryLogs(store.LogQuery{Operation: tc.operation})
		if err != nil || len(records.Items) != 1 || !strings.Contains(records.Items[0].Message, tc.message) {
			t.Fatalf("missing %s audit", tc.operation)
		}
	}
}

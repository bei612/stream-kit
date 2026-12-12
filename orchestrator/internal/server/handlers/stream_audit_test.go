package handlers

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stream-kit/orchestrator/internal/store"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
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

func TestStreamLeaseDiagnosticsSkipSuccessfulHeartbeats(t *testing.T) {
	st, err := store.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	var out bytes.Buffer
	logger := zap.New(zapcore.NewCore(zapcore.NewJSONEncoder(zap.NewProductionEncoderConfig()), zapcore.AddSync(&out), zap.InfoLevel))
	router := gin.New()
	router.Use(StreamRequestAudit(st, logger))
	const route = "/api/v1/client-sessions/:session_id/connections/:connection_id"
	record := func(c *gin.Context) {
		audit := requestAudit(c)
		audit.sessionID, audit.connectionID = c.Param("session_id"), c.Param("connection_id")
		audit.controlEpoch, audit.leaseExpiresAt = 42, time.Unix(1700000000, 0)
	}
	router.POST(route+"/heartbeat", func(c *gin.Context) {
		record(c)
		if c.Query("status") == "expired" {
			errResponse(c, http.StatusGone, "CONNECTION_LEASE_EXPIRED", "connection lease must be resumed")
			return
		}
		c.Status(http.StatusOK)
	})
	router.POST(route+"/resume", func(c *gin.Context) {
		record(c)
		requestAudit(c).resume.Checkpoint = 2300 * time.Microsecond
		c.Status(http.StatusOK)
	})
	const request = "/api/v1/client-sessions/test-session/connections/test-pad"
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, request+"/heartbeat", nil))
	if out.Len() != 0 {
		t.Fatal("normal heartbeat added request log traffic")
	}
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, request+"/heartbeat?status=expired", nil))
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, request+"/resume", nil))
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 || !strings.Contains(lines[0], "CONNECTION_LEASE_EXPIRED") ||
		!strings.Contains(lines[1], "connection_resume") {
		t.Fatalf("missing lease diagnostics: %s", out.String())
	}
	for _, field := range []string{`"resume_expired":`, `"write_wait_us":`, `"checkpoint_us":2300`, `"publish_us":`, `"manager_us":`} {
		if !strings.Contains(lines[1], field) || strings.Contains(lines[0], field) {
			t.Fatalf("incorrect scope for %q in %s", field, out.String())
		}
	}
	for _, line := range lines {
		for _, field := range []string{`"session_id":"test-session"`, `"connection_id":"test-pad"`, `"control_epoch":42`, `"lease_expires_at":`} {
			if !strings.Contains(line, field) {
				t.Fatalf("missing %q in %s", field, line)
			}
		}
	}
	records, err := st.QueryLogs(store.LogQuery{})
	if err != nil || records.Total != 0 {
		t.Fatal("lease request logs should use the service logger", records, err)
	}
}

package handlers

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stream-kit/orchestrator/internal/session"
	"github.com/stream-kit/orchestrator/internal/store"
	"go.uber.org/zap"
)

type streamRequestAudit struct {
	resume                                    session.ResumeTiming
	appID, sessionID, connectionID, errorCode string
	controlEpoch                              uint64
	leaseExpiresAt                            time.Time
}

func requestAudit(c *gin.Context) *streamRequestAudit {
	value, _ := c.Get("stream_request_audit")
	audit, _ := value.(*streamRequestAudit)
	return audit
}

// StreamRequestAudit records lifecycle requests before route authorization can
// reject them. Targets come only from verified credentials or database records.
func StreamRequestAudit(st *store.Store, logger *zap.Logger) gin.HandlerFunc {
	return func(c *gin.Context) {
		if st == nil || c.Request.Method != http.MethodPost {
			c.Next()
			return
		}
		var operation, label string
		switch c.FullPath() {
		case "/api/v1/watch/open":
			operation, label = "watch_open", "固定观看链接打开"
		case "/api/v1/apps/:app_id/launch":
			operation, label = "management_launch", "管理端打开"
		case "/api/v1/client-sessions/:session_id/connections/:connection_id/stop":
			operation, label = "controller_stop", "控制端停止"
		case "/api/v1/client-sessions/:session_id/connections/:connection_id/heartbeat":
			operation = "connection_heartbeat"
		case "/api/v1/client-sessions/:session_id/connections/:connection_id/resume":
			operation = "connection_resume"
		default:
			c.Next()
			return
		}
		audit := &streamRequestAudit{}
		c.Set("stream_request_audit", audit)
		started := time.Now()
		c.Next()
		if label == "" {
			// Successful periodic heartbeats must not generate disk traffic.
			if logger != nil && audit.sessionID != "" && (operation == "connection_resume" || c.Writer.Status() >= http.StatusBadRequest) {
				fields := []zap.Field{zap.String("operation", operation), zap.String("request_id", getRequestID(c)),
					zap.String("session_id", audit.sessionID), zap.String("connection_id", audit.connectionID),
					zap.Int("http_status", c.Writer.Status()), zap.String("error_code", audit.errorCode),
					zap.Uint64("control_epoch", audit.controlEpoch), zap.Time("lease_expires_at", audit.leaseExpiresAt),
					zap.Duration("duration", time.Since(started))}
				if operation == "connection_resume" {
					fields = append(fields, zap.Bool("resume_expired", audit.resume.Expired),
						zap.Int64("write_wait_us", audit.resume.WriteWait.Microseconds()),
						zap.Int64("checkpoint_us", audit.resume.Checkpoint.Microseconds()),
						zap.Int64("publish_us", audit.resume.Publication.Microseconds()),
						zap.Int64("manager_us", audit.resume.Total.Microseconds()))
				}
				logger.Info("串流连接租约请求", fields...)
			}
			return
		}

		client := "未知客户端"
		switch ua := c.Request.UserAgent(); {
		case strings.HasPrefix(ua, "StreamKit-Android/"):
			client = "Android 客户端"
		case strings.HasPrefix(ua, "Mozilla/"):
			client = "浏览器"
		}
		requestID := getRequestID(c)
		targetType, targetID := "request", requestID
		detail := gin.H{"request_id": requestID, "http_status": c.Writer.Status()}
		if audit.appID != "" {
			targetType, targetID = "app", audit.appID
		}
		if audit.sessionID != "" {
			targetType, targetID = "session", audit.sessionID
			detail["connection_id"] = audit.connectionID
		}
		result := "success"
		message := fmt.Sprintf("%s · %s · HTTP %d", label, client, c.Writer.Status())
		if c.Writer.Status() >= http.StatusBadRequest {
			result = "failure"
			if audit.errorCode != "" {
				message += " " + audit.errorCode
			}
		} else if c.Writer.Status() == http.StatusAccepted {
			message += " · 已受理，应用退出待确认"
		}
		if err := st.CreateLog(targetType, targetID, operation, result, message, detail); err != nil && logger != nil {
			logger.Error("串流请求审计写入失败", zap.String("request_id", requestID), zap.String("operation", operation))
		}
	}
}

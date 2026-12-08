package handlers

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/stream-kit/orchestrator/internal/store"
	"go.uber.org/zap"
)

type streamRequestAudit struct {
	appID, sessionID, connectionID, errorCode string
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
		default:
			c.Next()
			return
		}
		audit := &streamRequestAudit{}
		c.Set("stream_request_audit", audit)
		c.Next()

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

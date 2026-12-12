package handlers

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stream-kit/orchestrator/internal/session"
	"github.com/stream-kit/orchestrator/internal/store"
	"gorm.io/gorm"
)

type WatchLauncher interface{ LaunchApp(string) (string, error) }

// WatchHandler exchanges a durable application capability for the existing
// short-lived viewing authority. It never grants management or control rights.
type WatchHandler struct {
	linkMu       sync.RWMutex // order rotation/revocation against the rejoin commit
	store        *store.Store
	launcher     WatchLauncher
	clients      *ClientSessionHandler
	limiter      *rateLimiter
	stableOrigin string
}

func NewWatchHandler(st *store.Store, launcher WatchLauncher, clients *ClientSessionHandler, stableOrigin string) *WatchHandler {
	return &WatchHandler{store: st, launcher: launcher, clients: clients, limiter: newRateLimiter(60, time.Minute), stableOrigin: stableOrigin}
}

func (h *WatchHandler) Manage(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	id := c.Param("app_id")
	app, err := h.store.GetApp(id)
	if err != nil {
		errResponse(c, 404, "APP_NOT_FOUND", "应用不存在")
		return
	}
	token := ""
	if app.WatchToken != nil {
		token = *app.WatchToken
	}
	switch c.Request.Method {
	case "POST", "PUT":
		h.linkMu.Lock()
		token, err = h.store.PublishWatchLink(id, c.Request.Method == "PUT")
		h.linkMu.Unlock()
	case "DELETE":
		h.linkMu.Lock()
		err = h.store.DisableWatchLink(id)
		h.linkMu.Unlock()
		token = ""
	}
	if err != nil {
		errResponse(c, 500, "WATCH_LINK_FAILED", "无法保存固定观看链接")
		return
	}
	if c.Request.Method != "GET" {
		h.store.CreateLog("app", id, "watch_link_"+c.Request.Method, "success", "固定观看链接配置已更新", nil)
	}
	path := ""
	if token != "" {
		path = "/watch#key=" + token
	}
	okResponse(c, gin.H{"enabled": token != "", "path": path, "stable_origin": h.stableOrigin})
}

func (h *WatchHandler) Open(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	if !h.limiter.allow(c.RemoteIP()) {
		errResponse(c, 429, "RATE_LIMITED", "打开过于频繁，请稍后重试")
		return
	}
	app, err := h.store.AppForWatchToken(bearer(c))
	if err != nil {
		errResponse(c, 401, "WATCH_LINK_INVALID", "观看链接已失效或未启用，请向管理员获取新链接")
		return
	}
	if h.clients.sessions.SyncMedia == nil || len(h.clients.sessions.TicketSecret) == 0 {
		errResponse(c, 503, "MEDIA_CONTROL_UNAVAILABLE", "媒体服务尚未就绪")
		return
	}
	// Uses the app's stored executable, working directory, capture mode and args.
	// Viewer query strings cannot override the command or its arguments.
	path, err := h.launcher.LaunchApp(app.ID)
	if err != nil {
		errResponse(c, 503, "APP_UNAVAILABLE", "应用暂时无法启动，请联系管理员或稍后重试")
		return
	}
	uri, err := url.Parse("http://localhost:" + path)
	if err != nil {
		errResponse(c, 503, "APP_UNAVAILABLE", "应用串流地址无效")
		return
	}
	hostID, e1 := strconv.ParseInt(uri.Query().Get("hostId"), 10, 64)
	appID, e2 := strconv.ParseInt(uri.Query().Get("appId"), 10, 64)
	if e1 != nil || e2 != nil || hostID <= 0 || appID <= 0 || uri.Port() == "" {
		errResponse(c, 503, "APP_UNAVAILABLE", "应用串流地址无效")
		return
	}
	// Resolve again after the potentially slow launch lookup so a rotated link
	// cannot finish its pending admission using an obsolete capability.
	if _, err := h.store.AppForWatchToken(bearer(c)); err != nil {
		errResponse(c, 401, "WATCH_LINK_INVALID", "观看链接已失效")
		return
	}
	c.Header("X-Stream-Port", uri.Port())
	c.Set("username", "watch:"+app.ID)
	c.Set("watchBinding", h.binding(app.ID, bearer(c)))
	h.clients.invite(c, hostID, appID)
}

// Persist a scoped fingerprint only. Neither a copied fingerprint nor an
// expired connection credential can authorize this exchange.
func (h *WatchHandler) binding(appID, token string) string {
	mac := hmac.New(sha256.New, h.clients.invitationKey)
	mac.Write([]byte("watch-rejoin/v1\x00" + appID + "\x00" + token))
	return hex.EncodeToString(mac.Sum(nil))
}

// Rejoin never launches an app or creates a connection. Only the exact
// generation admitted through this link on this installation can be renewed.
func (h *WatchHandler) Rejoin(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	if !h.limiter.allow(c.RemoteIP()) {
		errResponse(c, 429, "RATE_LIMITED", "retry later")
		return
	}
	var req struct {
		SessionID    string `json:"session_id"`
		ConnectionID string `json:"connection_id"`
	}
	if err := decodeRequestJSON(c, &req, 4096, false); err != nil || req.SessionID == "" || req.ConnectionID == "" {
		errResponse(c, 400, "CONFIG_INVALID", "session and connection are required")
		return
	}
	device := androidDeviceID(c.GetHeader("X-StreamKit-Device"))
	key := bearer(c)
	h.linkMu.RLock()
	app, err := h.store.AppForWatchToken(key)
	if errors.Is(err, gorm.ErrRecordNotFound) || device == "" {
		h.linkMu.RUnlock()
		errResponse(c, 401, "WATCH_LINK_INVALID", "watch link or device invalid")
		return
	}
	if err != nil {
		h.linkMu.RUnlock()
		errResponse(c, 503, "WATCH_STORE_UNAVAILABLE", "watch store unavailable")
		return
	}
	manager := h.clients.sessions.Manager
	conn, err := manager.RejoinWatchDevice(req.SessionID, req.ConnectionID, device, h.binding(app.ID, key))
	h.linkMu.RUnlock()
	switch {
	case errors.Is(err, session.ErrNotFound), errors.Is(err, session.ErrInvalidState):
		errResponse(c, 410, "CONNECTION_TERMINATED", "connection cannot rejoin")
		return
	case errors.Is(err, session.ErrCapacity):
		errResponse(c, 429, "VIEWER_CAPACITY", "retry later")
		return
	case err != nil:
		respondSessionError(c, err)
		return
	}
	s, err := manager.Get(req.SessionID)
	if err != nil || s.Connections[req.ConnectionID] == nil {
		errResponse(c, 410, "CONNECTION_TERMINATED", "connection cannot rejoin")
		return
	}
	h.clients.respondConnection(c, s, conn)
}

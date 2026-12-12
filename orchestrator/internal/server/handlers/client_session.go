package handlers

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stream-kit/orchestrator/internal/identity"
	"github.com/stream-kit/orchestrator/internal/model"
	"github.com/stream-kit/orchestrator/internal/session"
)

// ClientSessionHandler adapts restricted browser commands to the same session
// domain used by administration. It does not maintain a second session registry.
type ClientSessionHandler struct {
	GatewayPublicURL string
	sessions         *SessionHandler
	invitationKey    []byte
	connectionKey    []byte
}

type ViewingInvitation struct {
	Invitation       string    `json:"invitation"`
	SessionID        string    `json:"session_id"`
	HostID           int64     `json:"host_id"`
	AppID            int64     `json:"app_id"`
	GatewayPublicURL string    `json:"gateway_public_url"`
	ExpiresAt        time.Time `json:"expires_at"`
}

type ClientConnectionState struct {
	SessionID       string              `json:"session_id"`
	HostID          int64               `json:"host_id"`
	AppID           int64               `json:"app_id"`
	Revision        uint64              `json:"revision"`
	ControlEpoch    uint64              `json:"control_epoch"`
	WatchGraceMS    int64               `json:"watch_grace_ms"`
	CanStopRemote   bool                `json:"can_stop_remote,omitempty"`
	Connection      *session.Connection `json:"connection"`
	Audio           ClientAudioPolicy   `json:"audio"`
	ConnectionToken string              `json:"connection_token"`
	TokenExpiresAt  time.Time           `json:"token_expires_at"`
}

// Viewer state is an explicit projection. Native endpoint identities and future
// administrator-only audio settings never travel with a connection capability.
type ClientAudioPolicy struct {
	ProgramGainDB          float64 `json:"program_gain_db"`
	MicrophoneGainDB       float64 `json:"microphone_gain_db"`
	MicrophoneEnabled      bool    `json:"microphone_enabled"`
	BroadcastControllerMic bool    `json:"broadcast_controller_microphone"`
	ControllerMonitor      bool    `json:"controller_monitor"`
}

func clientAudioPolicy(audio session.AudioConfig) ClientAudioPolicy {
	return ClientAudioPolicy{audio.ProgramGainDB, audio.MicrophoneGainDB, audio.MicrophoneEnabled, audio.BroadcastControllerMic, audio.ControllerMonitor}
}

func NewClientSessionHandler(sessions *SessionHandler, secret []byte) *ClientSessionHandler {
	return &ClientSessionHandler{sessions: sessions,
		invitationKey: identity.DeriveKey(secret, identity.Invitation),
		connectionKey: identity.DeriveKey(secret, identity.Connection)}
}

func bearer(c *gin.Context) string {
	value := c.GetHeader("Authorization")
	if !strings.HasPrefix(value, "Bearer ") {
		return ""
	}
	return strings.TrimPrefix(value, "Bearer ")
}

// Invite is mounted only behind management authentication. The invitation is
// valid for two minutes and admits viewers to exactly one rendering session.
func (h *ClientSessionHandler) Invite(c *gin.Context) {
	if h.sessions.SyncMedia == nil || len(h.sessions.TicketSecret) == 0 {
		errResponse(c, 503, "MEDIA_CONTROL_UNAVAILABLE", "managed streaming is not configured")
		return
	}
	var req struct {
		HostID int64 `json:"host_id"`
		AppID  int64 `json:"app_id"`
	}
	if err := decodeRequestJSON(c, &req, 0, false); err != nil {
		requestError(c, err, "CONFIG_INVALID", "host_id and app_id are required")
		return
	}
	h.invite(c, req.HostID, req.AppID)
}

func (h *ClientSessionHandler) invite(c *gin.Context, hostID, appID int64) {
	now := time.Now().UTC().Truncate(time.Second)
	expires := now.Add(2 * time.Minute)
	s, err := h.sessions.EnsureViewingSession(c.Request.Context(), hostID, appID, expires)
	if err != nil {
		if displayNotReady(c, err, false) {
			return
		}
		respondSessionError(c, err)
		return
	}
	token := identity.Sign(identity.Invitation, identity.Claims{Subject: c.GetString("username"), SessionID: s.ID, IssuedAt: now.Unix(), ExpiresAt: expires.Unix()}, h.invitationKey)
	c.Header("Cache-Control", "no-store")
	okResponse(c, ViewingInvitation{Invitation: token, SessionID: s.ID, HostID: s.HostID, AppID: s.AppID, GatewayPublicURL: h.GatewayPublicURL, ExpiresAt: expires})
}

func (h *ClientSessionHandler) Join(c *gin.Context) {
	claims, err := identity.Verify(bearer(c), identity.Invitation, h.invitationKey, time.Now())
	if err != nil {
		errResponse(c, 401, "INVITATION_INVALID", "invitation is invalid or expired")
		return
	}
	// Client-supplied labels never become authenticated identities.
	var req struct {
		ClientType                 string `json:"client_type"`
		SupportsStartupPreferences bool   `json:"supports_startup_preferences"`
	}
	if err := decodeRequestJSON(c, &req, 4096, false); err != nil && !errors.Is(err, io.EOF) {
		requestError(c, err, "CONFIG_INVALID", "invalid client metadata")
		return
	}
	deviceID := ""
	if proof := c.GetHeader("X-StreamKit-Device"); proof != "" {
		raw, err := base64.RawURLEncoding.Strict().DecodeString(proof)
		if err != nil || len(raw) != sha256.Size || req.ClientType != "android" {
			errResponse(c, 400, "CONFIG_INVALID", "invalid device credential")
			return
		}
		digest := sha256.Sum256(raw)
		deviceID = hex.EncodeToString(digest[:])
	}
	connection, err := h.sessions.Manager.JoinDeviceWithStartup(claims.SessionID, "guest:"+uuid.NewString(), req.ClientType, deviceID, req.SupportsStartupPreferences)
	if err != nil {
		respondSessionError(c, err)
		return
	}
	s, err := h.sessions.Manager.Get(claims.SessionID)
	if err != nil {
		respondSessionError(c, err)
		return
	}
	h.respondConnection(c, s, connection)
}

// Authorize rejects other credential kinds, cross-connection requests and
// revoked/expired leases before the endpoint can inspect or mutate a session.
func (h *ClientSessionHandler) Authorize() gin.HandlerFunc {
	return func(c *gin.Context) {
		claims, err := identity.Verify(bearer(c), identity.Connection, h.connectionKey, time.Now())
		if err != nil || claims.SessionID != c.Param("session_id") || claims.ConnectionID != c.Param("connection_id") {
			errResponse(c, http.StatusUnauthorized, "CONNECTION_UNAUTHORIZED", "connection credential is invalid")
			c.Abort()
			return
		}
		if audit := requestAudit(c); audit != nil {
			audit.sessionID, audit.connectionID = claims.SessionID, claims.ConnectionID
		}
		s, err := h.sessions.Manager.Get(claims.SessionID)
		if err != nil {
			errResponse(c, 410, "CONNECTION_TERMINATED", "connection is no longer active")
			c.Abort()
			return
		}
		conn, live := s.Connections[claims.ConnectionID]
		// Explicit disconnect also revokes dormant recovery authority. Other
		// commands still require a live lease and cannot use this exception.
		disconnecting := c.Request.Method == http.MethodDelete
		if !live {
			conn = s.Resumable[claims.ConnectionID]
		}
		if conn == nil || conn.UserID != claims.Subject || s.State == session.StateStopped || s.State == session.StateStopping {
			errResponse(c, 410, "CONNECTION_TERMINATED", "connection is no longer active")
			c.Abort()
			return
		}
		if audit := requestAudit(c); audit != nil {
			audit.controlEpoch, audit.leaseExpiresAt = s.ControlEpoch, conn.ExpiresAt
		}
		if !disconnecting && (!live || !time.Now().Before(conn.ExpiresAt)) {
			errResponse(c, 410, "CONNECTION_LEASE_EXPIRED", "connection lease must be resumed")
			c.Abort()
			return
		}
		c.Header("Cache-Control", "no-store")
		c.Next()
	}
}

func (h *ClientSessionHandler) Current(c *gin.Context) {
	s, err := h.sessions.Manager.Get(c.Param("session_id"))
	if err != nil {
		respondSessionError(c, err)
		return
	}
	conn, ok := s.Connections[c.Param("connection_id")]
	if !ok {
		respondSessionError(c, session.ErrNotFound)
		return
	}
	h.respondConnection(c, s, conn)
}

func (h *ClientSessionHandler) Heartbeat(c *gin.Context) {
	var req session.HeartbeatObservation
	if err := decodeRequestJSON(c, &req, 0, false); err != nil {
		requestError(c, err, "CONFIG_INVALID", "invalid heartbeat")
		return
	}
	if err := h.sessions.Manager.ObserveHeartbeat(c.Param("session_id"), c.Param("connection_id"), req); err != nil {
		respondSessionError(c, err)
		return
	}
	h.Current(c)
}

func (h *ClientSessionHandler) StopRemote(c *gin.Context) {
	var req struct {
		ExpectedEpoch uint64 `json:"expected_epoch"`
	}
	if err := decodeRequestJSON(c, &req, 4096, true); err != nil || req.ExpectedEpoch == 0 {
		requestError(c, err, "CONFIG_INVALID", "expected_epoch is required")
		return
	}
	if h.sessions.StopFromController == nil {
		errResponse(c, http.StatusServiceUnavailable, "MEDIA_CONTROL_UNAVAILABLE", "managed stop is unavailable")
		return
	}
	accepted, err := h.sessions.StopFromController(c.Request.Context(), c.Param("session_id"), c.Param("connection_id"), req.ExpectedEpoch)
	if !accepted {
		if err == nil {
			err = session.ErrInvalidState
		}
		respondSessionError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	if err != nil {
		c.JSON(http.StatusAccepted, gin.H{"status": "ok", "data": gin.H{"state": "stopping"}})
		return
	}
	okResponse(c, gin.H{"state": "stopped"})
}

// Resume validates the connection capability independently of the live lease.
// It cannot authenticate an invitation, another connection, or an expired token.
func (h *ClientSessionHandler) Resume(c *gin.Context) {
	claims, err := identity.Verify(bearer(c), identity.Connection, h.connectionKey, time.Now())
	if err != nil || claims.SessionID != c.Param("session_id") || claims.ConnectionID != c.Param("connection_id") {
		errResponse(c, 401, "CONNECTION_UNAUTHORIZED", "connection credential is invalid")
		return
	}
	if audit := requestAudit(c); audit != nil {
		audit.sessionID, audit.connectionID = claims.SessionID, claims.ConnectionID
	}
	conn, timing, err := h.sessions.Manager.ResumeWithTiming(claims.SessionID, claims.ConnectionID, claims.Subject)
	if audit := requestAudit(c); audit != nil {
		audit.resume = timing
	}
	if errors.Is(err, session.ErrNotFound) || errors.Is(err, session.ErrInvalidState) {
		errResponse(c, 410, "CONNECTION_TERMINATED", "connection can no longer resume; open a new viewing link")
		return
	}
	if err != nil {
		respondSessionError(c, err)
		return
	}
	s, err := h.sessions.Manager.Get(claims.SessionID)
	if err != nil {
		respondSessionError(c, err)
		return
	}
	h.respondConnection(c, s, conn)
}

func (h *ClientSessionHandler) respondConnection(c *gin.Context, s *session.RenderSession, conn *session.Connection) {
	conn = s.Connections[conn.ID]
	if conn == nil {
		respondSessionError(c, session.ErrNotFound)
		return
	}
	if audit := requestAudit(c); audit != nil {
		audit.controlEpoch, audit.leaseExpiresAt = s.ControlEpoch, conn.ExpiresAt
	}
	// Older tablets treat the exhibition bit as an instruction to open the mic and
	// mute playback. Keep the controller grant, but suppress that bundled default
	// when a legacy client cannot honor the administrator's chosen settings.
	view := *conn
	if !conn.SupportsStartupPreferences && view.ExhibitionStartup != nil {
		if *view.ExhibitionStartup != model.DefaultExhibitionStartup() {
			view.Exhibition = false
		}
		view.ExhibitionStartup = nil
	}
	now := time.Now().UTC()
	token := identity.Sign(identity.Connection, identity.Claims{Subject: conn.UserID, SessionID: s.ID, ConnectionID: conn.ID, IssuedAt: now.Unix(), ExpiresAt: now.Add(15 * time.Minute).Unix()}, h.connectionKey)
	c.Header("Cache-Control", "no-store")
	okResponse(c, ClientConnectionState{SessionID: s.ID, HostID: s.HostID, AppID: s.AppID, Revision: s.Revision, ControlEpoch: s.ControlEpoch, WatchGraceMS: session.WatchGrace.Milliseconds(),
		CanStopRemote: h.sessions.StopFromController != nil && s.CanStopFromConnection(conn.ID, now),
		Connection:    &view, Audio: clientAudioPolicy(s.Audio), ConnectionToken: token, TokenExpiresAt: now.Add(15 * time.Minute)})
}

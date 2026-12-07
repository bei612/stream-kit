package server

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stream-kit/orchestrator/internal/config"
	"github.com/stream-kit/orchestrator/internal/mediacontrol"
	"github.com/stream-kit/orchestrator/internal/session"
	"github.com/stream-kit/orchestrator/internal/ws"
)

// The managed application receives only its microphone availability. A seat
// credential cannot enumerate controllers, obtain audio, or change any policy.
func (s *Server) managedInput(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	credential, ok := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
	if !ok || len(credential) < 32 || len(credential) > 128 {
		c.Status(http.StatusUnauthorized)
		return
	}
	digest := sha256.Sum256([]byte(credential))
	for _, seat := range s.Config.Server.ManagedInputSeats {
		if origin := c.GetHeader("Origin"); origin != "" && origin != seat.Origin {
			continue
		}
		expected, err := hex.DecodeString(seat.CredentialSHA256)
		if err != nil || subtle.ConstantTimeCompare(digest[:], expected) != 1 {
			continue
		}
		if s.MediaControl == nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		if c.GetHeader("Accept") != "application/x-ndjson" {
			c.JSON(http.StatusOK, gin.H{"state": managedInputState(seat, s.MediaControl.Overview())})
			return
		}
		sub := ws.NewClient()
		if s.WSHub == nil || !s.WSHub.Register(sub) {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		defer s.WSHub.Unregister(sub)
		c.Header("Content-Type", "application/x-ndjson")
		c.Header("X-Accel-Buffering", "no")
		previous := ""
		emit := func(force bool) bool {
			state := managedInputState(seat, s.MediaControl.Overview())
			if force || state != previous {
				if json.NewEncoder(c.Writer).Encode(gin.H{"state": state}) != nil {
					return false
				}
				c.Writer.Flush()
				previous = state
			}
			return true
		}
		tick := time.NewTicker(2 * time.Second)
		defer tick.Stop()
		if !emit(true) {
			return
		}
		for {
			select {
			case <-c.Request.Context().Done():
				return
			case _, open := <-sub.Events():
				if !open || !emit(false) {
					return
				}
			case <-tick.C:
				if !emit(true) {
					return
				}
			}
		}
	}
	c.Status(http.StatusUnauthorized)
}

func managedInputState(seat config.ManagedInputSeat, overview mediacontrol.Overview) string {
	for _, r := range overview.Sessions {
		if r.HostID != seat.HostID || r.AppID != seat.AppID || r.State == session.StateStopped || r.State == session.StateStopping {
			continue
		}
		c := r.Connections[r.ControllerConnectionID]
		now := time.UnixMilli(overview.SampledAt)
		if c == nil || !r.Audio.MicrophoneEnabled || c.Role != "controller" || c.State != "connected" || !c.ExpiresAt.After(now) || !c.Microphone {
			return "off"
		}
		if r.Audio.Target.CaptureDeviceID != seat.CaptureDeviceID || r.Audio.Target.Mode == "disabled" {
			return "unavailable"
		}
		observed, ok := overview.Media.Observations[r.ID]
		if !overview.Media.LeaseValid || !overview.Media.ObservationsValid || !ok || observed.Revision != r.Revision || observed.MicrophoneTarget.Epoch != r.Audio.Target.Epoch {
			return "unavailable"
		}
		target := observed.MicrophoneTarget
		if target.State == "pending" || !c.MicrophoneLive && target.State == "idle" {
			return "opening"
		}
		if target.State != "device_open" || target.Device == nil || !target.Device.DeviceOpen || target.Error != nil || target.Device.Error != nil || !observed.UpstreamActive {
			return "unavailable"
		}
		if !c.MicrophoneLive {
			return "opening"
		}
		return "on"
	}
	return "off"
}

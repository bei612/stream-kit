package session

import (
	"fmt"
	"time"
)

// SetExhibitionDevice configures admission on subsequent opens. Active grants
// continue to be managed by Transfer/Release. Clearing also works while offline.
func (m *Manager) SetExhibitionDevice(expected, sessionID, connectionID string) error {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	if m.exhibitionDevice != expected {
		return ErrControllerChanged
	}
	target := ""
	if connectionID != "" || sessionID != "" {
		s := m.sessions[sessionID]
		if s == nil || s.State == StateStopping || s.State == StateStopped {
			return ErrNotFound
		}
		c := s.Connections[connectionID]
		if c == nil || c.DeviceID == "" || !time.Now().Before(c.ExpiresAt) {
			return ErrNotFound
		}
		target = c.DeviceID
	}
	if m.store == nil {
		return ErrPersistence
	}
	if err := m.store.SaveExhibitionDevice(target); err != nil {
		return fmt.Errorf("%w: %v", ErrPersistence, err)
	}
	m.mu.Lock()
	m.exhibitionDevice = target
	m.mu.Unlock()
	return nil
}

func (m *Manager) ExhibitionDevice() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.exhibitionDevice
}

// Explicit controller changes fence dormant peers too. A fresh manual open
// is a new connection; a media retry cannot undo the administrator's choice.
func revokeExhibitionResume(s *RenderSession, except string) {
	for _, peers := range []map[string]*Connection{s.Connections, s.Resumable} {
		for _, peer := range peers {
			if peer.DeviceID != "" {
				peer.ControlReleased = peer.ID != except
			}
		}
	}
}

// Called under the session mutation lock. An active controller always has priority.
func (m *Manager) admitExhibition(s *RenderSession, c *Connection, now time.Time) {
	c.Exhibition = false
	if c.ControlReleased || c.DeviceID == "" || c.DeviceID != m.exhibitionDevice {
		return
	}
	previous := s.Connections[s.ControllerConnectionID]
	if previous != nil && previous.ID != c.ID {
		if now.Before(previous.ExpiresAt) {
			return
		}
		previous.Role = "viewer"
		previous.Exhibition = false
		previous.Microphone = false
		previous.MicrophoneLive = false
	}
	c.Role = "controller"
	c.Exhibition = true
	s.ControllerConnectionID = c.ID
}

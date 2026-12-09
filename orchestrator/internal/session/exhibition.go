package session

import (
	"fmt"
	"math"
	"time"

	"github.com/stream-kit/orchestrator/internal/model"
)

func (m *Manager) SetExhibitionDevice(expected, sessionID, connectionID string) error {
	_, err := m.ConfigureExhibitionDevice(expected, nil, sessionID, connectionID, nil)
	return err
}

// ConfigureExhibitionDevice changes subsequent automatic grants and revokes
// existing automatic grants when the binding changes.
func (m *Manager) ConfigureExhibitionDevice(expected string, revision *uint64, sessionID, connectionID string, settings *model.ExhibitionSettings) (model.ExhibitionConfiguration, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	current := m.exhibition
	if current.DeviceID != expected || (revision != nil && current.Revision != *revision) {
		return current, ErrControllerChanged
	}
	next := current
	switch {
	case sessionID != "" || connectionID != "":
		s := m.sessions[sessionID]
		if s == nil || s.State == StateStopping || s.State == StateStopped {
			return current, ErrNotFound
		}
		c := s.Connections[connectionID]
		if c == nil || c.DeviceID == "" || c.ClientType != "android" || !time.Now().Before(c.ExpiresAt) {
			return current, ErrNotFound
		}
		if c.DeviceID != current.DeviceID {
			next.DeviceID = c.DeviceID
			next.ExhibitionSettings = model.ExhibitionSettings{Startup: model.DefaultExhibitionStartup()}
		}
	case settings == nil:
		next = model.ExhibitionConfiguration{Revision: current.Revision}
	case next.DeviceID == "":
		return current, ErrNotFound
	}
	if settings != nil {
		if revision == nil {
			return current, ErrInvalidState
		}
		next.ExhibitionSettings = *settings
	}
	if next == current {
		return current, nil
	}
	if current.Revision == math.MaxUint64 {
		return current, ErrInvalidState
	}
	next.Revision++
	if m.store == nil {
		return current, ErrPersistence
	}
	var updates []*RenderSession
	var records []*model.StreamSession
	if current.DeviceID != "" && next.DeviceID != current.DeviceID {
		now := time.Now().UTC()
		for _, s := range m.sessions {
			controller := s.Connections[s.ControllerConnectionID]
			var updated *RenderSession
			if controller != nil && controller.Exhibition && controller.DeviceID == current.DeviceID {
				updated = clone(s)
				c := updated.Connections[updated.ControllerConnectionID]
				c.Role = "viewer"
				c.Microphone = false
				c.MicrophoneLive = false
				clearExhibition(c)
				updated.ControllerConnectionID = ""
			}
			for id, peer := range s.Resumable {
				if peer.Exhibition && peer.DeviceID == current.DeviceID {
					if updated == nil {
						updated = clone(s)
					}
					clearExhibition(updated.Resumable[id])
				}
			}
			if updated == nil {
				continue
			}
			updated.UpdatedAt = now
			if err := m.prepareCommitLocked(updated); err != nil {
				return current, err
			}
			record, err := sessionRecord(updated)
			if err != nil {
				return current, fmt.Errorf("%w: %v", ErrPersistence, err)
			}
			updates = append(updates, updated)
			records = append(records, record)
		}
	}
	if err := m.store.SaveExhibitionConfiguration(next, records...); err != nil {
		return current, fmt.Errorf("%w: %v", ErrPersistence, err)
	}
	m.mu.Lock()
	m.exhibition = next
	for _, updated := range updates {
		m.sessions[updated.ID] = updated
	}
	m.mu.Unlock()
	for _, updated := range updates {
		m.notifyCommitted("stream_controller_changed", updated)
	}
	return next, nil
}

func (m *Manager) ExhibitionDevice() string {
	return m.ExhibitionConfiguration().DeviceID
}

func (m *Manager) ExhibitionConfiguration() model.ExhibitionConfiguration {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.exhibition
}

// The caller holds writeMu.
func (m *Manager) matchesExhibition(deviceID string, supportsStartup bool) bool {
	return deviceID != "" && deviceID == m.exhibition.DeviceID &&
		(supportsStartup || m.exhibition.Startup == model.DefaultExhibitionStartup())
}

// Called under the session mutation lock. An active controller always has priority.
func (m *Manager) admitExhibition(s *RenderSession, c *Connection, now time.Time) {
	clearExhibition(c)
	if !m.matchesExhibition(c.DeviceID, c.SupportsStartupPreferences) {
		return
	}
	previous := s.Connections[s.ControllerConnectionID]
	if previous != nil && previous.ID != c.ID {
		if now.Before(previous.ExpiresAt) {
			return
		}
		previous.Role = "viewer"
		clearExhibition(previous)
		previous.Microphone = false
		previous.MicrophoneLive = false
	}
	c.Role = "controller"
	c.Exhibition = true
	startup := m.exhibition.Startup
	c.ExhibitionStartup = &startup
	s.ControllerConnectionID = c.ID
}

func clearExhibition(c *Connection) {
	c.Exhibition = false
	c.ExhibitionStartup = nil
}

func clearDormantControl(s *RenderSession) {
	for _, peer := range s.Resumable {
		clearExhibition(peer)
	}
}

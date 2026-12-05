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

// Preferences are sampled on a new automatic grant. Binding changes revoke
// grants made under the old binding in the same transaction as the update.
func (m *Manager) ConfigureExhibitionDevice(expected string, revision *uint64, sessionID, connectionID string, settings *model.ExhibitionSettings) (model.ExhibitionConfiguration, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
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
	var revoked []*RenderSession
	var records []*model.StreamSession
	if current.DeviceID != "" && current.DeviceID != next.DeviceID {
		now := time.Now().UTC()
		for _, s := range m.sessions {
			c := s.Connections[s.ControllerConnectionID]
			if c == nil || !c.Exhibition || c.DeviceID != current.DeviceID {
				continue
			}
			update := clone(s)
			controller := update.Connections[c.ID]
			controller.Role = "viewer"
			controller.Microphone = false
			controller.MicrophoneLive = false
			clearExhibition(controller)
			update.ControllerConnectionID = ""
			update.UpdatedAt = now
			if err := m.prepareCommitLocked(update); err != nil {
				return current, err
			}
			record, err := sessionRecord(update)
			if err != nil {
				return current, fmt.Errorf("%w: %v", ErrPersistence, err)
			}
			revoked = append(revoked, update)
			records = append(records, record)
		}
	}
	if err := m.store.SaveExhibitionConfiguration(next, records...); err != nil {
		return current, fmt.Errorf("%w: %v", ErrPersistence, err)
	}
	m.exhibition = next
	for _, update := range revoked {
		m.publishCommitLocked(update, "stream_controller_changed")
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

func (m *Manager) matchesExhibition(deviceID string, supportsStartup bool) bool {
	// Legacy clients only support the original paired defaults. They cannot
	// replace a live connection if they cannot honor the saved preferences.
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

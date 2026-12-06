package session

import "time"

// transitionState makes terminal generations irreversible and centralizes
// capability revocation for both observed state changes and stop commands.
func transitionState(s *RenderSession, state string) error {
	if state != StateStarting && state != StateRunning && state != StateDegraded && state != StateStopping && state != StateStopped {
		return ErrInvalidState
	}
	if (s.State == StateStopped && state != StateStopped) ||
		(s.State == StateStopping && state != StateStopping && state != StateStopped) {
		return ErrInvalidState
	}
	s.State = state
	if state == StateStopping || state == StateStopped {
		s.ControllerConnectionID = ""
		s.Connections = map[string]*Connection{}
		s.Resumable = nil
	}
	return nil
}

// BeginStop revokes a target's current viewing generation before its native
// process is stopped. Persistence failure leaves every live capability intact;
// a committed stopping generation stays closed across retries and restarts.
func (m *Manager) BeginStop(hostID, appID int64) (string, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	var current *RenderSession
	for _, s := range m.sessions {
		if s.HostID == hostID && s.AppID == appID && s.State != StateStopped {
			if current != nil {
				return "", ErrInvalidState // Never partially revoke an ambiguous target.
			}
			current = s
		}
	}
	if current == nil {
		return "", nil
	}
	return m.beginStopLocked(current, time.Now(), false)
}

// CanStopFromConnection is the user-facing projection of the same live
// authority used to begin a controller stop.
func (s *RenderSession) CanStopFromConnection(connectionID string, now time.Time) bool {
	peer := s.Connections[connectionID]
	return peer != nil && s.ControllerConnectionID == connectionID && now.Before(peer.ExpiresAt) &&
		s.NativeInstanceID != "" && (s.State == StateRunning || s.State == StateDegraded)
}

// BeginControllerStop validates the connection and control epoch while holding
// the same writer lock as transfers, expiry and durable generation revocation.
func (m *Manager) BeginControllerStop(id, connectionID string, expectedEpoch uint64) (string, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	current := m.sessions[id]
	if current == nil {
		return "", ErrNotFound
	}
	now := time.Now()
	if expectedEpoch == 0 || current.ControlEpoch != expectedEpoch || !current.CanStopFromConnection(connectionID, now) {
		return "", ErrControllerChanged
	}
	if _, err := m.beginStopLocked(current, now, false); err != nil {
		return "", err
	}
	return current.NativeInstanceID, nil
}

// All explicit and observed stops share the same durable revocation boundary.
// Callers must hold writeMu and have already selected the authoritative generation.
func (m *Manager) beginStopLocked(current *RenderSession, now time.Time, observed bool) (string, error) {
	if current.State == StateStopping {
		return current.ID, nil
	}
	next := clone(current)
	next.ObservedStop = observed
	if err := transitionState(next, StateStopping); err != nil {
		return "", err
	}
	next.UpdatedAt = now.UTC()
	if err := m.commitLocked(next, "stream_session_state_changed"); err != nil {
		return "", err
	}
	return next.ID, nil
}

// CompleteStop marks only the generation whose native stop was confirmed.
// An administrator may subsequently create a fresh session, but old invitations
// and connection credentials continue to refer to the terminal generation.
func (m *Manager) CompleteStop(id string) error {
	if id == "" {
		return nil
	}
	return m.mutate(id, "stream_session_state_changed", func(s *RenderSession) error {
		if s.State != StateStopping && s.State != StateStopped {
			return ErrInvalidState
		}
		return transitionState(s, StateStopped)
	})
}

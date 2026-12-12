package session

import (
	"errors"
	"time"
)

const resumeRetention = 15 * time.Minute
const maxResumableConnections = 128

func pruneResumable(s *RenderSession, now time.Time) bool {
	changed := false
	for id, c := range s.Resumable {
		if c == nil || (c.WatchBinding == "" && !now.Before(c.ExpiresAt.Add(resumeRetention))) {
			delete(s.Resumable, id)
			changed = true
		}
	}
	return changed
}

func rememberExpired(s *RenderSession, c *Connection, now time.Time) {
	if c.WatchBinding == "" && !now.Before(c.ExpiresAt.Add(resumeRetention)) {
		return
	}
	if s.Resumable == nil {
		s.Resumable = map[string]*Connection{}
	}
	if len(s.Resumable) >= maxResumableConnections {
		var oldest *Connection
		for _, candidate := range s.Resumable {
			if oldest == nil || candidate.ExpiresAt.Before(oldest.ExpiresAt) {
				oldest = candidate
			}
		}
		if oldest != nil {
			delete(s.Resumable, oldest.ID)
		}
	}
	copy := copyConnection(c)
	copy.Role = "viewer"
	copy.Exhibition = false
	copy.State = "expired"
	copy.Microphone = false
	copy.MicrophoneLive = false
	s.Resumable[c.ID] = copy
}

// ResumeConnection restores only a credential-bound, temporarily expired peer.
// The handler verifies token purpose and expiry; explicit removal and terminal
// generations erase this authority. Retried responses do not create new peers.
func (m *Manager) ResumeConnection(id, connectionID, subject string) (*Connection, error) {
	return m.resume(id, connectionID, subject, "", "")
}

// RejoinWatchDevice requires both fresh permanent-link authorization and the
// installation proof. Only identity survives beyond the normal resume window.
// Explicit removal and native stop erase it under the same writer lock.
func (m *Manager) RejoinWatchDevice(id, connectionID, deviceID, binding string) (*Connection, error) {
	if binding == "" || deviceID == "" {
		return nil, ErrNotFound
	}
	return m.resume(id, connectionID, "", deviceID, binding)
}

func (m *Manager) resume(id, connectionID, subject, deviceID, binding string) (*Connection, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	current := m.sessions[id]
	if current == nil {
		return nil, ErrNotFound
	}
	if current.State == StateStopped || current.State == StateStopping {
		return nil, ErrInvalidState
	}
	now := time.Now().UTC()
	active := current.Connections[connectionID]
	c := active
	if c == nil {
		c = current.Resumable[connectionID]
	}
	if c == nil {
		return nil, ErrNotFound
	}
	if binding != "" {
		if c.ClientType != "android" || c.DeviceID != deviceID || c.WatchBinding != binding {
			return nil, ErrNotFound
		}
	} else if c.UserID != subject || !now.Before(c.ExpiresAt.Add(resumeRetention)) {
		return nil, ErrNotFound
	}
	if active != nil && now.Before(c.ExpiresAt) {
		result, err := m.renewConnectionLocked(current, connectionID, "stream_connection_resumed", func(_ *RenderSession, peer *Connection) {
			peer.State = "connected"
		})
		if !errors.Is(err, ErrConnectionLeaseExpired) {
			return result, err
		}
		// The checkpoint finished after the old lease expired. Follow the
		// expired path using the newly checkpointed revision.
		current = m.sessions[id]
		now = time.Now().UTC()
		if !now.Before(c.ExpiresAt.Add(resumeRetention)) {
			return nil, ErrNotFound
		}
	}

	next := clone(current)
	c = next.Connections[connectionID]
	if c == nil {
		c = next.Resumable[connectionID]
	}
	activePeers := 0
	for _, peer := range next.Connections {
		if now.Before(peer.ExpiresAt) {
			activePeers++
		}
	}
	if next.Policy.MaxViewers > 0 && activePeers >= next.Policy.MaxViewers {
		return nil, ErrCapacity
	}
	if next.ControllerConnectionID == connectionID {
		next.ControllerConnectionID = ""
	}
	c.Role = "viewer"
	c.Microphone = false
	c.MicrophoneLive = false
	m.admitExhibition(next, c, now)
	if c.Exhibition {
		// A resume can beat the expiry sweep. Even the same owner must
		// fence packets and delayed grants from its expired lease.
		next.ControlEpoch = next.Revision + 1
	}
	c.State = "connected"
	c.LastHeartbeatAt = now
	c.ExpiresAt = now.Add(connectionLease)
	next.Connections[connectionID] = c
	delete(next.Resumable, connectionID)
	next.UpdatedAt = now
	if err := m.commitLocked(next, "stream_connection_resumed"); err != nil {
		return nil, err
	}
	return copyConnection(c), nil
}

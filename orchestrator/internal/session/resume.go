package session

import (
	"errors"
	"log/slog"
	"time"
)

const resumeRetention = 15 * time.Minute
const maxResumableConnections = 128

func pruneResumable(s *RenderSession, now time.Time) bool {
	changed := false
	for id, c := range s.Resumable {
		if c == nil || !now.Before(c.ExpiresAt.Add(resumeRetention)) {
			delete(s.Resumable, id)
			changed = true
		}
	}
	return changed
}

func rememberExpired(s *RenderSession, c *Connection, now time.Time) {
	if !now.Before(c.ExpiresAt.Add(resumeRetention)) {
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
	// The dormant record can restore automatic control only if this was the
	// actual exhibition controller. No startup or input grant is active here.
	copy.ExhibitionStartup = nil
	copy.State = "expired"
	copy.Microphone = false
	copy.MicrophoneLive = false
	s.Resumable[c.ID] = copy
}

// ResumeTiming separates queueing, durable storage and publication for one
// authority request. A lease crossing its deadline can require two checkpoints.
type ResumeTiming struct {
	WriteWait, Checkpoint, Publication, Total time.Duration
	Expired                                   bool
}

// ResumeConnection restores only a credential-bound, temporarily expired peer.
// The handler verifies token purpose and expiry; explicit removal and terminal
// generations erase this authority. Retried responses do not create new peers.
func (m *Manager) ResumeConnection(id, connectionID, subject string) (*Connection, error) {
	conn, _, err := m.ResumeWithTiming(id, connectionID, subject)
	return conn, err
}

func (m *Manager) ResumeWithTiming(id, connectionID, subject string) (*Connection, ResumeTiming, error) {
	started := time.Now()
	var timing ResumeTiming
	conn, err := m.resumeConnection(id, connectionID, subject, &timing)
	timing.Total = time.Since(started)
	return conn, timing, err
}

func (m *Manager) resumeConnection(id, connectionID, subject string, timing *ResumeTiming) (*Connection, error) {
	var reportExpiryResume func()
	started := time.Now()
	m.writeMu.Lock()
	timing.WriteWait = time.Since(started)
	defer func() {
		m.writeMu.Unlock()
		if reportExpiryResume != nil {
			reportExpiryResume()
		}
	}()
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
	if c == nil || c.UserID != subject || !now.Before(c.ExpiresAt.Add(resumeRetention)) {
		return nil, ErrNotFound
	}
	if active != nil && now.Before(c.ExpiresAt) {
		result, err := m.renewConnectionLocked(current, connectionID, "stream_connection_resumed", timing, func(_ *RenderSession, peer *Connection) {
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

	timing.Expired = true
	next := clone(current)
	c = next.Connections[connectionID]
	if c == nil {
		c = next.Resumable[connectionID]
	}
	previousExpiry := c.ExpiresAt
	if next.Policy.MaxViewers > 0 && viewerCount(next, now, connectionID) >= next.Policy.MaxViewers {
		return nil, ErrCapacity
	}
	if next.ControllerConnectionID == connectionID {
		next.ControllerConnectionID = ""
	}
	restoreExhibition := c.Exhibition
	c.Role = "viewer"
	clearExhibition(c)
	c.Microphone = false
	c.MicrophoneLive = false
	if restoreExhibition {
		m.admitExhibition(next, c, now)
	}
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
	if err := m.commitTimedLocked(next, "stream_connection_resumed", timing); err != nil {
		return nil, err
	}
	reportExpiryResume = func() {
		slog.Info("stream connection resumed after lease expiry", "session_id", next.ID, "connection_id", c.ID,
			"previous_lease_expires_at", previousExpiry, "lease_expires_at", c.ExpiresAt,
			"previous_control_epoch", current.ControlEpoch, "control_epoch", next.ControlEpoch, "role", c.Role)
	}
	return copyConnection(c), nil
}

func viewerCount(s *RenderSession, now time.Time, replacingID string) int {
	count := 0
	for _, peers := range []map[string]*Connection{s.Connections, s.Resumable} {
		for id, peer := range peers {
			if id != replacingID && now.Before(peer.ExpiresAt.Add(WatchGrace)) {
				count++
			}
		}
	}
	return count
}

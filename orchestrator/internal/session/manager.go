package session

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"sort"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/stream-kit/orchestrator/internal/model"
	"github.com/stream-kit/orchestrator/internal/store"
	"github.com/stream-kit/orchestrator/internal/ws"
)

var ErrPersistence = errors.New("session persistence failed")
var ErrCapacity = errors.New("viewer limit reached")
var ErrNotFound = errors.New("stream session or connection not found")
var ErrControllerExists = errors.New("stream session already has a controller")
var ErrControllerChanged = errors.New("controller changed since the command was prepared")
var ErrAudioChanged = errors.New("audio settings changed since the command was prepared")
var ErrPolicyChanged = errors.New("session policy changed since the command was prepared")
var ErrInvalidState = errors.New("invalid stream session state")
var ErrConnectionLeaseExpired = errors.New("connection lease expired")

const (
	StateStarting = "starting"
	StateRunning  = "running"
	StateDegraded = "degraded"
	StateStopping = "stopping"
	StateStopped  = "stopped"

	connectionLease = 15 * time.Second
	// WatchGrace retains an existing media attachment after authority expires.
	WatchGrace = 30 * time.Second
)

type AudioConfig struct {
	Target                 AudioTarget `json:"target"`
	ProgramGainDB          float64     `json:"program_gain_db"`
	MicrophoneGainDB       float64     `json:"microphone_gain_db"`
	MicrophoneEnabled      bool        `json:"microphone_enabled"`
	BroadcastControllerMic bool        `json:"broadcast_controller_microphone"`
	ControllerMonitor      bool        `json:"controller_monitor"`
}

type Policy struct {
	ControllerDisconnectPolicy string `json:"controller_disconnect_policy"`
	MaxViewers                 int    `json:"max_viewers"`
	AllowViewerMicrophone      bool   `json:"allow_viewer_microphone"`
}

type Connection struct {
	DeviceID                   string                   `json:"device_id,omitempty"`
	Exhibition                 bool                     `json:"exhibition,omitempty"`
	ExhibitionStartup          *model.ExhibitionStartup `json:"exhibition_startup,omitempty"`
	SupportsStartupPreferences bool                     `json:"supports_startup_preferences,omitempty"`
	ID                         string                   `json:"connection_id"`
	UserID                     string                   `json:"user_id,omitempty"`
	ClientType                 string                   `json:"client_type"`
	Role                       string                   `json:"role"`
	State                      string                   `json:"state"`
	Microphone                 bool                     `json:"microphone"`
	MicrophoneLive             bool                     `json:"microphone_live"`
	ConnectedAt                time.Time                `json:"connected_at"`
	LastHeartbeatAt            time.Time                `json:"last_heartbeat_at"`
	ExpiresAt                  time.Time                `json:"expires_at"`
}

type RenderSession struct {
	ControlEpoch           uint64                 `json:"control_epoch"`
	Revision               uint64                 `json:"revision"`
	ID                     string                 `json:"session_id"`
	HostID                 int64                  `json:"host_id"`
	AppID                  int64                  `json:"app_id"`
	State                  string                 `json:"state"`
	ControllerConnectionID string                 `json:"controller_connection_id,omitempty"`
	Audio                  AudioConfig            `json:"audio"`
	Policy                 Policy                 `json:"policy"`
	Connections            map[string]*Connection `json:"connections"`
	Resumable              map[string]*Connection `json:"-"`
	CreatedAt              time.Time              `json:"created_at"`
	UpdatedAt              time.Time              `json:"updated_at"`
	AdmissionUntil         time.Time              `json:"admission_until"`
	NativeInstanceID       string                 `json:"native_instance_id,omitempty"`
	ObservedStop           bool                   `json:"observed_stop"`
}

type Manager struct {
	// Writers serialize validation, persistence and publication under writeMu.
	// Readers use mu to see a published snapshot without waiting for the disk.
	writeMu    sync.Mutex
	mu         sync.RWMutex
	exhibition model.ExhibitionConfiguration
	sessions   map[string]*RenderSession
	hub        *ws.Hub
	store      *store.Store
	changed    chan struct{}
}

func NewManager(hub *ws.Hub) *Manager {
	return &Manager{sessions: make(map[string]*RenderSession), hub: hub, changed: make(chan struct{}, 1)}
}

func NewManagerWithStore(hub *ws.Hub, st *store.Store) (*Manager, error) {
	m := NewManager(hub)
	m.store = st
	if st == nil {
		return m, nil
	}
	exhibition, err := st.ExhibitionConfiguration()
	if err != nil {
		return nil, err
	}
	m.exhibition = exhibition
	records, err := st.ListStreamSessions()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	for _, record := range records {
		s, err := fromRecord(record)
		if err != nil {
			return nil, err
		}
		// Stored identities can resume, but a live lease belongs to the
		// previous process. Preserve earlier deadlines for the resume window.
		for _, c := range s.Connections {
			if c.ExpiresAt.After(now) {
				c.ExpiresAt = now
			}
			c.Microphone = false
			c.MicrophoneLive = false
		}
		m.sessions[s.ID] = s
	}
	if _, err := m.PruneStoppedHistory(now); err != nil {
		return nil, err
	}
	if err := m.validateAudioTargets(); err != nil {
		return nil, err
	}
	return m, nil
}

func (m *Manager) List() []*RenderSession {
	sessions, _ := m.ListWithExhibition()
	return sessions
}

// ListWithExhibition reads the current sessions and tablet binding at one
// committed revision boundary.
func (m *Manager) ListWithExhibition() ([]*RenderSession, model.ExhibitionConfiguration) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]*RenderSession, 0, len(m.sessions))
	for _, s := range m.sessions {
		out = append(out, clone(s))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.Before(out[j].CreatedAt) })
	return out, m.exhibition
}

func (m *Manager) Get(id string) (*RenderSession, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	s, ok := m.sessions[id]
	if !ok {
		return nil, ErrNotFound
	}
	return clone(s), nil
}

func (m *Manager) Ensure(hostID, appID int64) (*RenderSession, error) {
	return m.EnsureAdmission(hostID, appID, time.Time{})
}

func (m *Manager) EnsureAdmission(hostID, appID int64, until time.Time) (*RenderSession, error) {
	return m.EnsureAdmissionWithAudioTarget(hostID, appID, until, nil)
}

// EnsureAdmissionWithAudioTarget saves the invitation expiry and the initial
// route under the generation lock. Existing sessions keep their live route.
func (m *Manager) EnsureAdmissionWithAudioTarget(hostID, appID int64, until time.Time, defaultTarget *model.AudioEndpointSelection) (*RenderSession, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	for _, s := range m.sessions {
		if s.HostID == hostID && s.AppID == appID && s.State != StateStopped {
			if s.State == StateStopping {
				return nil, ErrInvalidState
			}
			if until.After(s.AdmissionUntil) {
				next := clone(s)
				next.AdmissionUntil, next.UpdatedAt = until, time.Now().UTC()
				if err := m.commitLocked(next, "stream_session_state_changed"); err != nil {
					return nil, err
				}
				return clone(next), nil
			}
			return clone(s), nil
		}
	}
	if hostID <= 0 || appID <= 0 || hostID > math.MaxUint32 || appID > math.MaxUint32 {
		return nil, ErrInvalidState
	}
	now := time.Now().UTC()
	target := AudioTarget{Mode: "upstream"}
	if defaultTarget != nil {
		if !defaultTarget.Valid() {
			return nil, ErrInvalidState
		}
		target = AudioTargetFromSelection(*defaultTarget)
	}
	target.Epoch = 1
	s := &RenderSession{ID: uuid.NewString(), HostID: hostID, AppID: appID, State: StateStarting, Audio: AudioConfig{Target: target, MicrophoneEnabled: true, BroadcastControllerMic: true}, Policy: Policy{ControllerDisconnectPolicy: "release", MaxViewers: 20}, Connections: map[string]*Connection{}, CreatedAt: now, UpdatedAt: now}
	s.AdmissionUntil = until
	if err := m.commitLocked(s, "stream_session_created"); err != nil {
		return nil, err
	}
	return clone(s), nil
}

// mutate is the single boundary for all session commands. A rejected command or
// failed durable write never changes the live state or emits a success event.
func (m *Manager) mutate(id, event string, change func(*RenderSession) error) error {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	current, ok := m.sessions[id]
	if !ok {
		return ErrNotFound
	}
	next := clone(current)
	if err := change(next); err != nil {
		return err
	}
	next.UpdatedAt = time.Now().UTC()
	return m.commitLocked(next, event)
}

// The caller holds writeMu. The session becomes visible only after persistence.
func (m *Manager) commitLocked(next *RenderSession, event string) error {
	return m.commitTimedLocked(next, event, nil)
}

func (m *Manager) commitTimedLocked(next *RenderSession, event string, timing *ResumeTiming) error {
	if err := m.persistNextLocked(next, timing); err != nil {
		return err
	}
	if timing != nil {
		started := time.Now()
		defer func() { timing.Publication += time.Since(started) }()
	}
	m.mu.Lock()
	m.sessions[next.ID] = next
	m.mu.Unlock()
	m.notifyCommitted(event, next)
	return nil
}

func (m *Manager) persistNextLocked(next *RenderSession, timing *ResumeTiming) error {
	if timing != nil {
		started := time.Now()
		defer func() { timing.Checkpoint += time.Since(started) }()
	}
	if err := m.prepareCommitLocked(next); err != nil {
		return err
	}
	if err := m.persist(next); err != nil {
		return fmt.Errorf("%w: %v", ErrPersistence, err)
	}
	return nil
}

func (m *Manager) prepareCommitLocked(next *RenderSession) error {
	if next.Revision == math.MaxUint64 {
		return ErrInvalidState
	}
	// Reservation safety applies to every committed configuration and state.
	if err := m.checkAudioTargetReservation(next); err != nil {
		return err
	}
	next.Revision++
	// The ownership generation is durable, independent of heartbeat revisions,
	// and survives coalesced A -> B -> A publications.
	previous := m.sessions[next.ID]
	if previous == nil || previous.ControllerConnectionID != next.ControllerConnectionID ||
		((previous.State == StateStopping || previous.State == StateStopped) != (next.State == StateStopping || next.State == StateStopped)) {
		next.ControlEpoch = next.Revision
	}
	return nil
}

func (m *Manager) notifyCommitted(event string, next *RenderSession) {
	m.emit(event, next)
	select {
	case m.changed <- struct{}{}:
	default:
	}
}

// Changes coalesces published state for the single media reconciler. The
// consumer always reads a full snapshot, so a burst cannot lose final state.
func (m *Manager) Changes() <-chan struct{} { return m.changed }

func (m *Manager) SetState(id, state string) error {
	return m.mutate(id, "stream_session_state_changed", func(s *RenderSession) error { return transitionState(s, state) })
}

func (m *Manager) AddConnection(id, userID string) (*Connection, error) {
	return m.AddClientConnection(id, userID, "unknown")
}

// Client type is bounded, untrusted presentation metadata, never authorization.
func (m *Manager) AddClientConnection(id, userID, clientType string) (*Connection, error) {
	return m.JoinDevice(id, userID, clientType, "")
}

func (m *Manager) JoinDevice(id, userID, clientType, deviceID string) (*Connection, error) {
	return m.JoinDeviceWithStartup(id, userID, clientType, deviceID, false)
}

func (m *Manager) JoinDeviceWithStartup(id, userID, clientType, deviceID string, supportsStartup bool) (*Connection, error) {
	if clientType == "" {
		clientType = "unknown"
	}
	if clientType != "unknown" && clientType != "web" && clientType != "android" {
		return nil, ErrInvalidState
	}
	var result *Connection
	err := m.mutate(id, "stream_connection_changed", func(s *RenderSession) error {
		if s.State == StateStopped || s.State == StateStopping {
			return ErrInvalidState
		}
		if m.matchesExhibition(deviceID, supportsStartup) {
			// A new open supersedes this tablet's old media and resumable tokens,
			// including when the old peer still occupies the last viewer slot.
			for key, peer := range s.Connections {
				if peer.DeviceID == deviceID {
					delete(s.Connections, key)
					if s.ControllerConnectionID == key {
						s.ControllerConnectionID = ""
					}
				}
			}
			for key, peer := range s.Resumable {
				if peer.DeviceID == deviceID {
					delete(s.Resumable, key)
				}
			}
		}
		now := time.Now().UTC()
		if s.Policy.MaxViewers > 0 && viewerCount(s, now, "") >= s.Policy.MaxViewers {
			return ErrCapacity
		}
		c := &Connection{ID: uuid.NewString(), UserID: userID, ClientType: clientType, Role: "viewer", State: "connected", ConnectedAt: now, LastHeartbeatAt: now, ExpiresAt: now.Add(connectionLease)}
		c.DeviceID = deviceID
		c.SupportsStartupPreferences = supportsStartup
		m.admitExhibition(s, c, now)
		s.Connections[c.ID] = c
		result = copyConnection(c)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (m *Manager) Claim(id, connectionID string) error {
	return m.mutate(id, "stream_controller_changed", func(s *RenderSession) error {
		if s.State == StateStopping || s.State == StateStopped {
			return ErrInvalidState
		}
		c, ok := s.Connections[connectionID]
		if !ok || !time.Now().Before(c.ExpiresAt) {
			return ErrNotFound
		}
		if s.ControllerConnectionID != "" && s.ControllerConnectionID != connectionID {
			return ErrControllerExists
		}
		for _, peer := range s.Connections {
			peer.Role = "viewer"
			clearExhibition(peer)
		}
		clearDormantControl(s)
		c.Role = "controller"
		s.ControllerConnectionID = connectionID
		return nil
	})
}
func (m *Manager) Release(id string) error {
	return m.mutate(id, "stream_controller_changed", func(s *RenderSession) error {
		for _, peer := range s.Connections {
			peer.Role = "viewer"
			clearExhibition(peer)
			peer.MicrophoneLive = false
		}
		clearDormantControl(s)
		s.ControllerConnectionID = ""
		return nil
	})
}

// Transfer compares the observed ownership generation, not the heartbeat
// revision. Even A -> B -> A cannot make a stale administrator command valid.
func (m *Manager) Transfer(id, connectionID, expectedControllerID string, expectedEpoch uint64) error {
	return m.mutate(id, "stream_controller_changed", func(s *RenderSession) error {
		if s.State == StateStopped || s.State == StateStopping {
			return ErrInvalidState
		}
		if s.ControllerConnectionID != expectedControllerID || s.ControlEpoch != expectedEpoch {
			return ErrControllerChanged
		}
		c, ok := s.Connections[connectionID]
		if !ok || !time.Now().Before(c.ExpiresAt) {
			return ErrNotFound
		}
		for _, peer := range s.Connections {
			peer.Role = "viewer"
			clearExhibition(peer)
			peer.MicrophoneLive = false
		}
		clearDormantControl(s)
		c.Role = "controller"
		s.ControllerConnectionID = connectionID
		return nil
	})
}
func (m *Manager) UpdateAudio(id string, cfg AudioConfig) error {
	return m.updateAudio(id, cfg, nil)
}

// CompareAndSetAudio protects administrator edits from stale page snapshots.
// Endpoint routing has an independent epoch and is excluded from this compare.
func (m *Manager) CompareAndSetAudio(id string, cfg, expected AudioConfig) error {
	expected.Target = AudioTarget{}
	return m.updateAudio(id, cfg, &expected)
}

func (m *Manager) updateAudio(id string, cfg AudioConfig, expected *AudioConfig) error {
	if math.IsNaN(cfg.ProgramGainDB) || math.IsNaN(cfg.MicrophoneGainDB) || cfg.ProgramGainDB < -60 || cfg.ProgramGainDB > 12 || cfg.MicrophoneGainDB < -60 || cfg.MicrophoneGainDB > 12 {
		return ErrInvalidState
	}
	return m.mutate(id, "stream_audio_changed", func(s *RenderSession) error {
		current := s.Audio
		current.Target = AudioTarget{}
		if expected != nil && current != *expected {
			return ErrAudioChanged
		}
		// Routing has its own compare-and-set command; gain/mute updates cannot
		// overwrite endpoint selection from an older page snapshot.
		cfg.Target = s.Audio.Target
		s.Audio = cfg
		if !cfg.MicrophoneEnabled {
			for _, peer := range s.Connections {
				peer.MicrophoneLive = false
			}
		}
		return nil
	})
}
func (m *Manager) UpdatePolicy(id string, p Policy) error {
	return m.updatePolicy(id, p, nil)
}

func (m *Manager) CompareAndSetPolicy(id string, p, expected Policy) error {
	return m.updatePolicy(id, p, &expected)
}

func (m *Manager) updatePolicy(id string, p Policy, expected *Policy) error {
	if p.AllowViewerMicrophone || p.MaxViewers < 0 || p.ControllerDisconnectPolicy != "release" {
		return ErrInvalidState
	}
	return m.mutate(id, "stream_policy_changed", func(s *RenderSession) error {
		if expected != nil && s.Policy != *expected {
			return ErrPolicyChanged
		}
		s.Policy = p
		return nil
	})
}
func (m *Manager) Disconnect(id, connectionID string) error {
	return m.mutate(id, "stream_connection_changed", func(s *RenderSession) error {
		_, active := s.Connections[connectionID]
		_, resumable := s.Resumable[connectionID]
		if !active && !resumable {
			return ErrNotFound
		}
		delete(s.Connections, connectionID)
		delete(s.Resumable, connectionID)
		if s.ControllerConnectionID == connectionID {
			s.ControllerConnectionID = ""
		}
		return nil
	})
}

// ObservedControlEpoch is zero only when an older client omits the field.
type ObservedControlEpoch uint64

func (epoch *ObservedControlEpoch) UnmarshalJSON(data []byte) error {
	var value uint64
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	if value == 0 {
		return errors.New("control_epoch must be positive")
	}
	*epoch = ObservedControlEpoch(value)
	return nil
}

type HeartbeatObservation struct {
	Microphone   bool                 `json:"microphone"`
	Live         bool                 `json:"microphone_live"`
	ControlEpoch ObservedControlEpoch `json:"control_epoch,omitempty"`
}

func (m *Manager) Heartbeat(id, connectionID string, microphone, live bool) error {
	return m.ObserveHeartbeat(id, connectionID, HeartbeatObservation{Microphone: microphone, Live: live})
}

func (m *Manager) ObserveHeartbeat(id, connectionID string, observation HeartbeatObservation) error {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	current := m.sessions[id]
	if current == nil || current.Connections[connectionID] == nil {
		return ErrNotFound
	}
	peer := current.Connections[connectionID]
	if !time.Now().Before(peer.ExpiresAt) {
		return ErrConnectionLeaseExpired
	}
	microphone := observation.Microphone
	live := observation.Live && microphone && current.Audio.MicrophoneEnabled && current.ControllerConnectionID == connectionID
	stale := observation.ControlEpoch != 0 && uint64(observation.ControlEpoch) != current.ControlEpoch
	if stale || (peer.Microphone == microphone && peer.MicrophoneLive == live) {
		// The signed media snapshot has its own publication timestamp. A
		// lease extension needs a fresh snapshot, with the same authority
		// revision, and never waits for a SQLite write of its own.
		next := clone(current)
		m.mu.Lock()
		now := time.Now().UTC()
		if !now.Before(peer.ExpiresAt) {
			m.mu.Unlock()
			return ErrConnectionLeaseExpired
		}
		c := next.Connections[connectionID]
		c.LastHeartbeatAt = now
		c.ExpiresAt = now.Add(connectionLease)
		m.sessions[id] = next
		m.mu.Unlock()
		m.notifyCommitted("stream_connection_changed", next)
		return nil
	}
	_, err := m.renewConnectionLocked(current, connectionID, "stream_connection_changed", nil, func(_ *RenderSession, c *Connection) {
		c.Microphone = microphone
		c.MicrophoneLive = live
	})
	return err
}

// Checkpoint the last accepted lease. A write that crosses its deadline must
// neither publish a renewed lease nor leave one behind for a service restart.
func (m *Manager) renewConnectionLocked(current *RenderSession, connectionID, event string, timing *ResumeTiming, update func(*RenderSession, *Connection)) (*Connection, error) {
	next := clone(current)
	next.UpdatedAt = time.Now().UTC()
	if err := m.persistNextLocked(next, timing); err != nil {
		return nil, err
	}
	if timing != nil {
		started := time.Now()
		defer func() { timing.Publication += time.Since(started) }()
	}
	c := next.Connections[connectionID]
	m.mu.Lock()
	now := time.Now().UTC()
	expired := !now.Before(c.ExpiresAt)
	if !expired {
		c.LastHeartbeatAt = now
		c.ExpiresAt = now.Add(connectionLease)
		if update != nil {
			update(next, c)
		}
	}
	m.sessions[next.ID] = next
	m.mu.Unlock()
	m.notifyCommitted(event, next)
	if expired {
		return nil, ErrConnectionLeaseExpired
	}
	return copyConnection(c), nil
}

func (m *Manager) SweepExpired(now time.Time) (int, error) {
	type expiry struct {
		sessionID          string
		peer               *Connection
		controlEpoch       uint64
		previousController bool
	}
	var expiries []expiry
	m.writeMu.Lock()
	defer func() {
		m.writeMu.Unlock()
		for _, event := range expiries {
			peer := event.peer
			slog.Info("stream connection lease expired", "session_id", event.sessionID, "connection_id", peer.ID,
				"last_heartbeat_at", peer.LastHeartbeatAt, "lease_expires_at", peer.ExpiresAt,
				"control_epoch", event.controlEpoch, "previous_controller", event.previousController)
		}
	}()
	count := 0
	for _, current := range m.sessions {
		next := clone(current)
		var expired []*Connection
		changed := pruneResumable(next, now)
		for id, c := range next.Connections {
			if !now.Before(c.ExpiresAt) {
				rememberExpired(next, c, now)
				delete(next.Connections, id)
				if next.ControllerConnectionID == id {
					next.ControllerConnectionID = ""
				}
				expired = append(expired, c)
			}
		}
		if len(expired) == 0 && !changed {
			continue
		}
		next.UpdatedAt = now.UTC()
		if err := m.commitLocked(next, "stream_connection_expired"); err != nil {
			return count, err
		}
		for _, peer := range expired {
			expiries = append(expiries, expiry{next.ID, peer, next.ControlEpoch, current.ControllerConnectionID == peer.ID})
		}
		count += len(expired)
	}
	if _, err := m.pruneStoppedHistoryLocked(now); err != nil {
		return count, err
	}
	return count, nil
}
func (m *Manager) RunLeaseReaper(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 5 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case now := <-ticker.C:
			if _, err := m.SweepExpired(now); err != nil {
				slog.Error("session lease persistence failed", "error", err)
			}
		case <-ctx.Done():
			return
		}
	}
}
func (m *Manager) emit(typ string, s *RenderSession) {
	if m.hub != nil {
		m.hub.Broadcast(ws.Event{Type: typ, Data: clone(s)})
	}
}
func (m *Manager) persist(s *RenderSession) error {
	if m.store == nil {
		return nil
	}
	record, err := sessionRecord(s)
	if err != nil {
		return err
	}
	return m.store.UpsertStreamSession(record)
}

func sessionRecord(s *RenderSession) (*model.StreamSession, error) {
	audio, policy, connections, err := store.EncodeStreamSessionSnapshot(s.Audio, s.Policy, s.Connections)
	if err != nil {
		return nil, err
	}
	resumable, err := json.Marshal(s.Resumable)
	if err != nil {
		return nil, err
	}
	return &model.StreamSession{ID: s.ID, Revision: s.Revision, ControlEpoch: s.ControlEpoch, HostID: s.HostID, AppID: s.AppID, State: s.State, ControllerConnectionID: s.ControllerConnectionID, AudioJSON: audio, PolicyJSON: policy, ConnectionsJSON: connections, ResumableJSON: string(resumable), CreatedAt: s.CreatedAt, UpdatedAt: s.UpdatedAt, AdmissionUntil: s.AdmissionUntil, NativeInstanceID: s.NativeInstanceID, ObservedStop: s.ObservedStop}, nil
}

func fromRecord(record model.StreamSession) (*RenderSession, error) {
	s := &RenderSession{ID: record.ID, Revision: record.Revision, ControlEpoch: record.ControlEpoch, HostID: record.HostID, AppID: record.AppID, State: record.State, ControllerConnectionID: record.ControllerConnectionID, CreatedAt: record.CreatedAt, UpdatedAt: record.UpdatedAt, Connections: map[string]*Connection{}}
	s.AdmissionUntil = record.AdmissionUntil
	s.NativeInstanceID = record.NativeInstanceID
	s.ObservedStop = record.ObservedStop
	if err := store.DecodeStreamSessionSnapshot(&record, &s.Audio, &s.Policy, &s.Connections); err != nil {
		return nil, err
	}
	// Legacy "manual" was accepted but never implemented: expired controllers
	// have always been revoked. Normalize the label to that actual behavior.
	if s.Policy.ControllerDisconnectPolicy == "manual" {
		s.Policy.ControllerDisconnectPolicy = "release"
	}
	if record.ResumableJSON != "" {
		if err := json.Unmarshal([]byte(record.ResumableJSON), &s.Resumable); err != nil {
			return nil, err
		}
	}
	if s.Audio.Target == (AudioTarget{}) {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal([]byte(record.AudioJSON), &fields); err != nil {
			return nil, err
		}
		if _, present := fields["target"]; present {
			return nil, ErrInvalidState
		}
		// Existing snapshots had no endpoint routing. Native upstream delivery
		// retains its previous capability-gated behavior after migration.
		s.Audio.Target = AudioTarget{Epoch: max(1, s.Revision), Mode: "upstream"}
	}
	if !s.Audio.Target.Valid() || s.Audio.Target.Epoch == 0 || s.Audio.Target.Epoch > s.Revision {
		return nil, ErrInvalidState
	}
	if s.Connections == nil {
		s.Connections = map[string]*Connection{}
	}
	return s, nil
}
func clone(s *RenderSession) *RenderSession {
	if s == nil {
		return nil
	}
	x := *s
	x.Connections = make(map[string]*Connection, len(s.Connections))
	for id, c := range s.Connections {
		x.Connections[id] = copyConnection(c)
	}
	x.Resumable = make(map[string]*Connection, len(s.Resumable))
	for id, c := range s.Resumable {
		x.Resumable[id] = copyConnection(c)
	}
	return &x
}
func copyConnection(c *Connection) *Connection {
	if c == nil {
		return nil
	}
	x := *c
	if c.ExhibitionStartup != nil {
		startup := *c.ExhibitionStartup
		x.ExhibitionStartup = &startup
	}
	return &x
}

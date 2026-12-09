// Package mediacontrol owns the versioned control-plane/media-plane contract.
// Signed full snapshots converge after missed updates; short leases fail closed
// when the control plane is unavailable. Browser input never writes this state.
package mediacontrol

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/stream-kit/orchestrator/internal/model"
	"github.com/stream-kit/orchestrator/internal/session"
	"go.uber.org/zap"
)

const SigningContext = "stream-kit/media-state/v3\n"

type Connection struct {
	ID             string `json:"connection_id"`
	ExpiresAt      int64  `json:"expires_at_ms"`
	WatchExpiresAt int64  `json:"watch_expires_at_ms,omitempty"`
}

// Keep the versioned wire projection explicit. New durable domain fields must
// not silently become protocol extensions an older gateway could ignore.
type AudioPolicy struct {
	Target                 session.AudioTarget `json:"target"`
	ProgramGainDB          float64             `json:"program_gain_db"`
	MicrophoneGainDB       float64             `json:"microphone_gain_db"`
	MicrophoneEnabled      bool                `json:"microphone_enabled"`
	BroadcastControllerMic bool                `json:"broadcast_controller_microphone"`
	ControllerMonitor      bool                `json:"controller_monitor"`
}

func projectAudio(audio session.AudioConfig) AudioPolicy {
	return AudioPolicy{audio.Target, audio.ProgramGainDB, audio.MicrophoneGainDB, audio.MicrophoneEnabled, audio.BroadcastControllerMic, audio.ControllerMonitor}
}

type Session struct {
	ControlEpoch uint64       `json:"control_epoch"`
	ID           string       `json:"session_id"`
	Revision     uint64       `json:"revision"`
	HostID       int64        `json:"host_id"`
	AppID        int64        `json:"app_id"`
	ControllerID string       `json:"controller_connection_id"`
	Connections  []Connection `json:"connections"`
	Audio        AudioPolicy  `json:"audio"`
}
type Envelope struct {
	SchemaVersion int       `json:"schema_version"`
	IssuedAt      int64     `json:"issued_at_ms"`
	ExpiresAt     int64     `json:"expires_at_ms"`
	Sessions      []Session `json:"sessions"`
}
type Publisher struct {
	routeErrors map[string]string
	nodes       map[string]*NodeClient
	*NodeClient
	// Serialize signed envelopes and acknowledgements without holding the
	// status lock during gateway requests. Callers can stop waiting for a turn.
	publishGate chan struct{}
	lastIssued  int64
	mu          sync.Mutex
	status      Status
	manager     *session.Manager
}

type Status struct {
	Reachable             bool                          `json:"reachable"`
	LeaseValid            bool                          `json:"lease_valid"`
	AcknowledgedAt        int64                         `json:"acknowledged_at_ms"`
	LeaseExpiresAt        int64                         `json:"lease_expires_at_ms"`
	Revisions             map[string]uint64             `json:"applied_revisions"`
	ObservedAt            int64                         `json:"observed_at_ms"`
	ObservationsValid     bool                          `json:"observations_valid"`
	ObservationsExpiresAt int64                         `json:"observations_expires_at_ms"`
	Observations          map[string]SessionObservation `json:"observations"`
}

// Overview pairs current durable sessions with the last authenticated media
// acknowledgement. A mismatch represents reconciliation in flight, rather than
// separately cached HTTP responses. Reading this projection grants no authority.
type Overview struct {
	ExhibitionDevice   string                        `json:"exhibition_device"`
	ExhibitionSettings model.ExhibitionConfiguration `json:"exhibition_settings"`
	SampledAt          int64                         `json:"sampled_at_ms"`
	Sessions           []*session.RenderSession      `json:"sessions"`
	Media              Status                        `json:"media"`
}

func (p *Publisher) Overview() Overview {
	p.mu.Lock()
	defer p.mu.Unlock()
	var device model.ExhibitionConfiguration
	sessions := []*session.RenderSession{}
	if p.manager != nil {
		sessions, device = p.manager.ListWithExhibition()
	}
	now := time.Now().UnixMilli()
	return Overview{ExhibitionDevice: device.DeviceID, ExhibitionSettings: device, SampledAt: now, Sessions: sessions, Media: p.statusLocked(now, sessions)}
}

func (p *Publisher) Status() Status {
	p.mu.Lock()
	defer p.mu.Unlock()
	var sessions []*session.RenderSession
	if p.manager != nil {
		sessions = p.manager.List()
	}
	return p.statusLocked(time.Now().UnixMilli(), sessions)
}

func (p *Publisher) statusLocked(now int64, sessions []*session.RenderSession) Status {
	s := p.status
	s.LeaseValid = now < s.LeaseExpiresAt
	s.ObservationsExpiresAt = min(s.LeaseExpiresAt, s.AcknowledgedAt+observationFreshnessMS)
	s.ObservationsValid = s.Reachable && s.LeaseValid && now >= s.AcknowledgedAt && now < s.ObservationsExpiresAt
	s.Observations = make(map[string]SessionObservation, len(p.status.Observations))
	for id, observation := range p.status.Observations {
		s.Observations[id] = cloneObservation(observation)
	}
	s.Revisions = make(map[string]uint64, len(p.status.Revisions))
	for id, rev := range p.status.Revisions {
		s.Revisions[id] = rev
	}
	for _, session := range sessions {
		if message := p.routeErrors[session.Audio.Target.NodeID]; session.Audio.Target.Mode == "remote" && message != "" {
			if observation, ok := s.Observations[session.ID]; ok && observation.MicrophoneTarget.State == "pending" {
				observation.MicrophoneTarget.State = "device_failed"
				detail := "目标路由：" + message
				observation.MicrophoneTarget.Error = &detail
				s.Observations[session.ID] = observation
			}
		}
	}
	return s
}

func New(manager *session.Manager, baseURL, secret string) *Publisher {
	return NewWithTransport(manager, baseURL, secret, nil)
}

func NewWithTransport(manager *session.Manager, baseURL, secret string, transport http.RoundTripper) *Publisher {
	if manager == nil || baseURL == "" || secret == "" {
		return nil
	}
	return &Publisher{
		manager:     manager,
		NodeClient:  newNodeClient(baseURL, secret, transport),
		publishGate: make(chan struct{}, 1),
	}
}
func (p *Publisher) Sync(ctx context.Context) (err error) {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case p.publishGate <- struct{}{}:
	}
	defer func() { <-p.publishGate }()
	if err := ctx.Err(); err != nil {
		return err
	}
	defer func() {
		if err != nil && ctx.Err() == nil {
			p.mu.Lock()
			p.status.Reachable = false
			p.mu.Unlock()
		}
	}()
	// Capture the cutoff before reading committed sessions. A heartbeat can
	// renew the sampled session immediately after the read. Filtering that
	// older snapshot with a later clock could publish a same-epoch revocation.
	sampledAt := time.Now().UnixMilli()
	sessions := p.manager.List()
	envelope := p.envelope(sampledAt, sessions)
	body, err := json.Marshal(envelope)
	if err != nil {
		return err
	}
	mac := hmac.New(sha256.New, p.secret)
	mac.Write([]byte(SigningContext))
	mac.Write(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.baseURL+"/internal/v3/media-state", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Stream-State-Signature", hex.EncodeToString(mac.Sum(nil)))
	resp, err := p.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("media state rejected: HTTP %d", resp.StatusCode)
	}
	responseBody, err := io.ReadAll(io.LimitReader(resp.Body, observationMaxBytes+1))
	if err != nil {
		return err
	}
	ack, err := decodeAcknowledgement(p.secret, resp.Header.Get("X-Stream-Observation-Signature"), responseBody, envelope, time.Now().UnixMilli())
	if err != nil {
		return err
	}
	status := Status{
		Reachable:      true,
		AcknowledgedAt: time.Now().UnixMilli(),
		LeaseExpiresAt: envelope.ExpiresAt,
		ObservedAt:     ack.ObservedAt,
		Observations:   make(map[string]SessionObservation, len(ack.Sessions)),
		Revisions:      make(map[string]uint64, len(envelope.Sessions)),
	}
	for _, observation := range ack.Sessions {
		status.Observations[observation.SessionID] = observation
	}
	for _, s := range envelope.Sessions {
		status.Revisions[s.ID] = s.Revision
	}
	p.mu.Lock()
	p.status = status
	p.mu.Unlock()
	return nil
}

func (p *Publisher) envelope(sampledAt int64, sessions []*session.RenderSession) Envelope {
	issuedAt := max(sampledAt, p.lastIssued+1)
	p.lastIssued = issuedAt
	return Envelope{SchemaVersion: 3, IssuedAt: issuedAt, ExpiresAt: issuedAt + 10000, Sessions: projectSessions(sessions, sampledAt)}
}

func projectSessions(sessions []*session.RenderSession, now int64) []Session {
	projection := make([]Session, 0, len(sessions))
	for _, s := range sessions {
		if s.State == session.StateStopped || s.State == session.StateStopping {
			continue
		}
		item := Session{ID: s.ID, ControlEpoch: s.ControlEpoch, Revision: s.Revision, HostID: s.HostID, AppID: s.AppID, Audio: projectAudio(s.Audio), Connections: []Connection{}}
		if controller := s.Connections[s.ControllerConnectionID]; controller != nil && controller.ExpiresAt.UnixMilli() > now {
			item.ControllerID = controller.ID
		}
		for _, peers := range []map[string]*session.Connection{s.Connections, s.Resumable} {
			for _, c := range peers {
				expires := c.ExpiresAt.UnixMilli()
				watchExpires := expires + session.WatchGrace.Milliseconds()
				if now < watchExpires {
					item.Connections = append(item.Connections, Connection{ID: c.ID, ExpiresAt: expires, WatchExpiresAt: watchExpires})
				}
			}
		}
		projection = append(projection, item)
	}
	return projection
}
func (p *Publisher) Run(ctx context.Context, logger *zap.Logger) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		if err := p.Sync(ctx); err != nil && ctx.Err() == nil {
			logger.Warn("media state reconciliation failed", zap.Error(err))
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-p.manager.Changes():
		}
	}
}

// ConfigureNodes installs the immutable startup registry before serving requests.
func (p *Publisher) ConfigureNodes(nodes map[string]*NodeClient) {
	p.nodes = make(map[string]*NodeClient)
	for id, client := range nodes {
		if id != "primary" {
			p.nodes[id] = client
		}
	}
}

func (p *Publisher) setRouteError(nodeID string, err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.routeErrors == nil {
		p.routeErrors = map[string]string{}
	}
	if err == nil {
		delete(p.routeErrors, nodeID)
	} else {
		p.routeErrors[nodeID] = err.Error()
	}
}

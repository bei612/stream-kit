package session

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stream-kit/orchestrator/internal/store"
	"gorm.io/gorm"
)

func expiredPeer(t *testing.T, m *Manager) (*RenderSession, *Connection) {
	t.Helper()
	s, err := m.Ensure(1, 2)
	if err != nil {
		t.Fatal(err)
	}
	c, err := m.AddClientConnection(s.ID, "viewer-owner", "android")
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Claim(s.ID, c.ID); err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	m.sessions[s.ID].Connections[c.ID].ExpiresAt = time.Now().Add(-time.Second)
	m.mu.Unlock()
	return s, c
}

func TestExpiredResumePersistsAndNeverRestoresControl(t *testing.T) {
	st, err := store.New(filepath.Join(t.TempDir(), "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m, err := NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	s, c := expiredPeer(t, m)
	if n, err := m.SweepExpired(time.Now()); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	current, _ := m.Get(s.ID)
	if len(current.Connections) != 0 || current.ControllerConnectionID != "" || len(current.Resumable) != 1 {
		t.Fatal("expiry retained active authority")
	}
	public, _ := json.Marshal(current)
	if strings.Contains(string(public), c.ID) {
		t.Fatal("dormant credential exposed in public projection")
	}
	m, err = NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.ResumeConnection(s.ID, c.ID, "wrong-owner"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	resumed, timing, err := m.ResumeWithTiming(s.ID, c.ID, c.UserID)
	if err != nil || resumed.Role != "viewer" || resumed.ClientType != "android" || resumed.MicrophoneLive || resumed.Microphone {
		t.Fatal(resumed, err)
	}
	current, _ = m.Get(s.ID)
	if current.ControllerConnectionID != "" || len(current.Resumable) != 0 || len(current.Connections) != 1 {
		t.Fatal("resume restored authority or duplicated membership")
	}
	_, retry, err := m.ResumeWithTiming(s.ID, c.ID, c.UserID)
	if err != nil {
		t.Fatal("response retry failed", err)
	}
	if !timing.Expired || retry.Expired {
		t.Fatalf("wrong resume path: %+v, %+v", timing, retry)
	}
	for _, sample := range []ResumeTiming{timing, retry} {
		if sample.Checkpoint <= 0 || sample.Total < sample.WriteWait+sample.Checkpoint+sample.Publication {
			t.Fatalf("inconsistent resume timings: %+v", sample)
		}
	}
	if err := m.Disconnect(s.ID, c.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := m.ResumeConnection(s.ID, c.ID, c.UserID); !errors.Is(err, ErrNotFound) {
		t.Fatal("explicit revocation was resurrected", err)
	}
}

func TestResumeBeforeReaperAndTerminalRevocation(t *testing.T) {
	for _, operation := range []string{"resume", "disconnect", "stop", "retention", "capacity"} {
		t.Run(operation, func(t *testing.T) {
			m := NewManager(nil)
			s, c := expiredPeer(t, m)
			want := error(nil)
			switch operation {
			case "disconnect":
				m.SweepExpired(time.Now())
				m.Disconnect(s.ID, c.ID)
				want = ErrNotFound
			case "stop":
				m.SweepExpired(time.Now())
				m.BeginStop(1, 2)
				want = ErrInvalidState
			case "retention":
				m.SweepExpired(time.Now().Add(resumeRetention))
				want = ErrNotFound
			case "capacity":
				m.SweepExpired(time.Now())
				m.mu.Lock()
				m.sessions[s.ID].Policy.MaxViewers = 1
				m.mu.Unlock()
				if _, err := m.AddConnection(s.ID, "other"); !errors.Is(err, ErrCapacity) {
					t.Fatal("existing watcher lost its slot during grace", err)
				}
				if err := m.mutate(s.ID, "stream_connection_changed", func(s *RenderSession) error {
					s.Resumable[c.ID].ExpiresAt = time.Now().Add(-WatchGrace - time.Second)
					return nil
				}); err != nil {
					t.Fatal(err)
				}
				if _, err := m.AddConnection(s.ID, "other"); err != nil {
					t.Fatal(err)
				}
				want = ErrCapacity
			}
			peer, err := m.ResumeConnection(s.ID, c.ID, c.UserID)
			if !errors.Is(err, want) {
				t.Fatal(peer, err, want)
			}
			if err == nil && peer.Role != "viewer" {
				t.Fatal("expired controller restored")
			}
		})
	}
}

func TestResumeRetentionBound(t *testing.T) {
	s := &RenderSession{}
	now := time.Now()
	for i := 0; i < maxResumableConnections+20; i++ {
		c := &Connection{ID: time.Unix(int64(i), 0).String(), ExpiresAt: now.Add(-time.Duration(i) * time.Second)}
		rememberExpired(s, c, now)
	}
	if len(s.Resumable) != maxResumableConnections {
		t.Fatal("unbounded resume state")
	}
	if !pruneResumable(s, now.Add(resumeRetention)) || len(s.Resumable) != 0 {
		t.Fatal("expired resume state retained")
	}
}

func TestResumePersistenceFailurePreservesDormantState(t *testing.T) {
	st, err := store.New(filepath.Join(t.TempDir(), "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	m, err := NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	s, c := expiredPeer(t, m)
	if _, err := m.SweepExpired(time.Now()); err != nil {
		t.Fatal(err)
	}
	before, _ := m.Get(s.ID)
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := m.ResumeConnection(s.ID, c.ID, c.UserID); !errors.Is(err, ErrPersistence) {
		t.Fatal(err)
	}
	after, _ := m.Get(s.ID)
	if after.Revision != before.Revision || len(after.Connections) != 0 || len(after.Resumable) != 1 {
		t.Fatal("failed persistence published recovery")
	}
}

func TestUnchangedHeartbeatRenewsWithoutDatabaseWrite(t *testing.T) {
	st := historyStore(t)
	m, err := NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	s, err := m.Ensure(1, 2)
	if err != nil {
		t.Fatal(err)
	}
	peer, err := m.AddClientConnection(s.ID, "tablet", "android")
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Claim(s.ID, peer.ID); err != nil {
		t.Fatal(err)
	}
	before, err := m.Get(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.DB.Callback().Update().Before("gorm:update").Register("test:deny_lease_write", func(tx *gorm.DB) {
		if tx.Statement.Table == "stream_sessions" {
			tx.AddError(errors.New("session database unavailable"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	<-m.Changes() // Drain the initial admission and controller assignment.
	if err := m.Heartbeat(s.ID, peer.ID, false, false); err != nil {
		t.Fatal(err)
	}
	select {
	case <-m.Changes():
	default:
		t.Fatal("lease update did not notify the media publisher")
	}
	current, err := m.Get(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if current.Revision != before.Revision || current.ControlEpoch != before.ControlEpoch ||
		!current.Connections[peer.ID].ExpiresAt.After(before.Connections[peer.ID].ExpiresAt) {
		t.Fatal("heartbeat did not renew the lease at the existing authority revision")
	}
	if err := m.Heartbeat(s.ID, peer.ID, true, true); !errors.Is(err, ErrPersistence) {
		t.Fatalf("microphone state change skipped persistence: %v", err)
	}
	current, _ = m.Get(s.ID)
	if current.Connections[peer.ID].MicrophoneLive {
		t.Fatal("failed write published microphone authority")
	}
}

func TestRestartExpiresPersistedControllerLease(t *testing.T) {
	st := historyStore(t)
	m, err := NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	s, err := m.Ensure(1, 2)
	if err != nil {
		t.Fatal(err)
	}
	peer, err := m.AddClientConnection(s.ID, "tablet", "android")
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Claim(s.ID, peer.ID); err != nil {
		t.Fatal(err)
	}
	if err := m.Heartbeat(s.ID, peer.ID, true, true); err != nil {
		t.Fatal(err)
	}
	if err := m.UpdateAudio(s.ID, s.Audio); err != nil {
		t.Fatal(err)
	}
	before, err := m.Get(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	restarted, err := NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	current, err := restarted.Get(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	loaded := current.Connections[peer.ID]
	if loaded.ExpiresAt.After(time.Now()) || loaded.Microphone || loaded.MicrophoneLive {
		t.Fatal("restart restored live microphone or connection authority")
	}
	if err := restarted.Heartbeat(s.ID, peer.ID, false, false); !errors.Is(err, ErrConnectionLeaseExpired) {
		t.Fatalf("a heartbeat revived the previous process's lease: %v", err)
	}
	resumed, err := restarted.ResumeConnection(s.ID, peer.ID, peer.UserID)
	if err != nil || resumed.Role != "viewer" || resumed.MicrophoneLive {
		t.Fatal("authorized resume did not return as a viewer", resumed, err)
	}
	current, err = restarted.Get(s.ID)
	if err != nil || current.ControlEpoch <= before.ControlEpoch || current.ControllerConnectionID != "" {
		t.Fatal("resume reused previous control authority", current, err)
	}
}

func TestRenewalCannotRestoreControlAfterItsCheckpointMissesTheLease(t *testing.T) {
	for _, operation := range []string{"heartbeat", "resume"} {
		t.Run(operation, func(t *testing.T) {
			st := historyStore(t)
			m, err := NewManagerWithStore(nil, st)
			if err != nil {
				t.Fatal(err)
			}
			s, err := m.Ensure(1, 50)
			if err != nil {
				t.Fatal(err)
			}
			peer, err := m.AddClientConnection(s.ID, "tablet", "android")
			if err != nil {
				t.Fatal(err)
			}
			if err := m.Claim(s.ID, peer.ID); err != nil {
				t.Fatal(err)
			}
			due := time.Now().Add(2 * time.Second)
			if err := m.mutate(s.ID, "test deadline", func(next *RenderSession) error {
				next.Connections[peer.ID].ExpiresAt = due
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			before, err := m.Get(s.ID)
			if err != nil {
				t.Fatal(err)
			}
			entered, release := make(chan struct{}), make(chan struct{})
			var gate, finish sync.Once
			unblock := func() { finish.Do(func() { close(release) }) }
			defer unblock()
			if err := st.DB.Callback().Update().Before("gorm:update").Register("test:block_lease_checkpoint", func(tx *gorm.DB) {
				if tx.Statement.Table == "stream_sessions" {
					gate.Do(func() { close(entered); <-release })
				}
			}); err != nil {
				t.Fatal(err)
			}
			result := make(chan error, 1)
			go func() {
				if operation == "heartbeat" {
					result <- m.Heartbeat(s.ID, peer.ID, true, true)
					return
				}
				_, err := m.ResumeConnection(s.ID, peer.ID, peer.UserID)
				result <- err
			}()
			select {
			case <-entered:
			case err := <-result:
				t.Fatalf("renewal did not reach checkpoint: %v", err)
			case <-time.After(time.Second):
				t.Fatal("checkpoint did not start")
			}
			time.Sleep(time.Until(due))
			unblock()
			err = <-result
			current, getErr := m.Get(s.ID)
			if getErr != nil {
				t.Fatal(getErr)
			}
			c := current.Connections[peer.ID]
			if c.MicrophoneLive || c.Microphone {
				t.Fatal("late renewal retained microphone authority")
			}
			if operation == "heartbeat" {
				if !errors.Is(err, ErrConnectionLeaseExpired) || c.ExpiresAt.After(due) {
					t.Fatal("late heartbeat renewed an expired connection", err, c)
				}
			} else if err != nil || c.Role != "viewer" || current.ControllerConnectionID != "" || current.ControlEpoch <= before.ControlEpoch {
				t.Fatal("late resume did not start a new viewer grant", err, c)
			}
			reopened, err := NewManagerWithStore(nil, st)
			if err != nil {
				t.Fatal(err)
			}
			stored, err := reopened.Get(s.ID)
			if err != nil {
				t.Fatal(err)
			}
			durable := stored.Connections[peer.ID]
			if durable.MicrophoneLive || (durable.Role == "controller" && durable.ExpiresAt.After(due)) {
				t.Fatal("restart restored an expired controller lease", durable)
			}
		})
	}
}

// A reconnect can arrive while an in-flight heartbeat and a retried resume
// still target the same live connection. Any revocation must win in all orders.
func TestConcurrentEarlyResumeAndHeartbeat(t *testing.T) {
	for _, action := range []string{"renew", "release", "disconnect", "stop"} {
		t.Run(action, func(t *testing.T) {
			m := NewManager(nil)
			s, err := m.Ensure(1, 2)
			if err != nil {
				t.Fatal(err)
			}
			pad, err := m.AddClientConnection(s.ID, "tablet", "android")
			if err != nil {
				t.Fatal(err)
			}
			if err := m.Claim(s.ID, pad.ID); err != nil {
				t.Fatal(err)
			}
			before, err := m.Get(s.ID)
			if err != nil {
				t.Fatal(err)
			}
			start := make(chan struct{})
			var wg sync.WaitGroup
			for range 2 {
				wg.Go(func() {
					<-start
					c, err := m.ResumeConnection(s.ID, pad.ID, pad.UserID)
					if action == "stop" && errors.Is(err, ErrInvalidState) ||
						action == "disconnect" && errors.Is(err, ErrNotFound) {
						return
					}
					if err != nil || c.ID != pad.ID {
						t.Errorf("unexpected resume result: %v, %v", c, err)
					}
				})
			}
			wg.Go(func() {
				<-start
				err := m.ObserveHeartbeat(s.ID, pad.ID, HeartbeatObservation{
					Microphone: true, Live: true, ControlEpoch: ObservedControlEpoch(before.ControlEpoch),
				})
				if (action == "stop" || action == "disconnect") && errors.Is(err, ErrNotFound) {
					return
				}
				if err != nil {
					t.Errorf("heartbeat: %v", err)
				}
			})
			wg.Go(func() {
				<-start
				switch action {
				case "release":
					err = m.Release(s.ID)
				case "disconnect":
					err = m.Disconnect(s.ID, pad.ID)
				case "stop":
					_, err = m.BeginStop(s.HostID, s.AppID)
				}
			})
			close(start)
			wg.Wait()
			if err != nil {
				t.Fatal(err)
			}
			after, err := m.Get(s.ID)
			if err != nil {
				t.Fatal(err)
			}
			if len(after.Resumable) != 0 {
				t.Fatal("unexpected dormant recovery grant")
			}
			if action != "renew" && (after.ControllerConnectionID != "" || after.ControlEpoch <= before.ControlEpoch) {
				t.Fatal("revoked controller survived recovery")
			}
			if action == "stop" || action == "disconnect" {
				if len(after.Connections) != 0 {
					t.Fatal("terminal operation left a live connection")
				}
				return
			}
			c := after.Connections[pad.ID]
			if len(after.Connections) != 1 || c == nil || !c.ExpiresAt.After(pad.ExpiresAt) {
				t.Fatal("recovery must renew exactly the original connection")
			}
			if action == "release" {
				if c.Role != "viewer" || c.MicrophoneLive {
					t.Fatal("late recovery reactivated control or microphone")
				}
			} else if after.ControllerConnectionID != pad.ID || after.ControlEpoch != before.ControlEpoch || !c.MicrophoneLive {
				t.Fatal("live renewal lost authority or changed control epoch")
			}
		})
	}
}

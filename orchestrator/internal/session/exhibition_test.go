package session

import (
	"errors"
	"testing"
	"time"

	"github.com/stream-kit/orchestrator/internal/model"
)

func TestExhibitionPreferencesPersistAndApplyOnAdmission(t *testing.T) {
	st := historyStore(t)
	if err := st.DB.Create(&model.ExhibitionBinding{ID: 1, DeviceID: "pad"}).Error; err != nil {
		t.Fatal(err)
	}
	m, err := NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	before := m.ExhibitionConfiguration()
	if before.Startup != model.DefaultExhibitionStartup() {
		t.Fatal("existing binding lost its defaults", before)
	}
	settings := model.ExhibitionSettings{Name: "Lenovo Pad", Startup: model.ExhibitionStartup{AutoMicrophone: true}}
	saved, err := m.ConfigureExhibitionDevice(before.DeviceID, &before.Revision, "", "", &settings)
	if err != nil || saved.ExhibitionSettings != settings || saved.Revision != before.Revision+1 {
		t.Fatal(saved, err)
	}
	m, err = NewManagerWithStore(nil, st)
	if err != nil || m.ExhibitionConfiguration() != saved {
		t.Fatal("offline preferences did not survive restart", err)
	}
	s, err := m.Ensure(1, 42)
	if err != nil {
		t.Fatal(err)
	}
	pad, err := m.JoinDeviceWithStartup(s.ID, "guest", "android", "pad", true)
	if err != nil || pad.ExhibitionStartup == nil || *pad.ExhibitionStartup != settings.Startup {
		t.Fatal(pad, err)
	}
	legacy, err := m.JoinDevice(s.ID, "legacy", "android", "pad")
	if err != nil || legacy.Role != "viewer" || legacy.Exhibition {
		t.Fatal("legacy client was granted unsupported startup policy", legacy, err)
	}
	settings.Startup = model.ExhibitionStartup{MutePlayback: true}
	if _, err := m.ConfigureExhibitionDevice(saved.DeviceID, &saved.Revision, "", "", &settings); err != nil {
		t.Fatal(err)
	}
	active, err := m.Get(s.ID)
	if err != nil || active.ControllerConnectionID != pad.ID || active.Connections[pad.ID].ExhibitionStartup == nil ||
		*active.Connections[pad.ID].ExhibitionStartup != saved.Startup {
		t.Fatal("legacy join or preference edit changed an active grant", err)
	}
	rejoined, err := m.JoinDeviceWithStartup(s.ID, "guest", "android", "pad", true)
	if err != nil || rejoined.ID == pad.ID || rejoined.ExhibitionStartup == nil || *rejoined.ExhibitionStartup != settings.Startup {
		t.Fatal(rejoined, err)
	}
}

func TestExhibitionTabletAdmissionAndRebinding(t *testing.T) {
	st := historyStore(t)
	manager, err := NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	ensure := func(app int64) *RenderSession {
		t.Helper()
		s, err := manager.Ensure(1, app)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	join := func(s *RenderSession, device string) *Connection {
		t.Helper()
		c, err := manager.JoinDevice(s.ID, "guest", "android", device)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	s := ensure(10)
	first := join(s, "pad")
	if first.Exhibition || first.Role != "viewer" {
		t.Fatal(first)
	}
	if err := manager.SetExhibitionDevice("", s.ID, first.ID); err != nil {
		t.Fatal(err)
	}
	manager, err = NewManagerWithStore(nil, st)
	if err != nil || manager.ExhibitionDevice() != "pad" {
		t.Fatal(err)
	}
	s = ensure(20)
	if c := join(s, "another"); c.Exhibition || c.Role != "viewer" {
		t.Fatal(c)
	}
	pad := join(s, "pad")
	if !pad.Exhibition || pad.Role != "controller" {
		t.Fatal(pad)
	}
	next := join(s, "pad")
	if !next.Exhibition || next.ID == pad.ID {
		t.Fatal(next)
	}
	if _, err := manager.ResumeConnection(s.ID, pad.ID, pad.UserID); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	other := join(s, "other")
	current, err := manager.Get(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := manager.Transfer(s.ID, other.ID, next.ID, current.ControlEpoch); err != nil {
		t.Fatal(err)
	}
	if c := join(s, "pad"); c.Role != "viewer" || c.Exhibition {
		t.Fatal("overrode operator", c)
	}
	if err := manager.SetExhibitionDevice("outdated", "", ""); !errors.Is(err, ErrControllerChanged) {
		t.Fatal(err)
	}
	if err := manager.SetExhibitionDevice("pad", "", ""); err != nil {
		t.Fatal(err)
	}
	if c := join(ensure(30), "pad"); c.Exhibition || c.Role != "viewer" {
		t.Fatal(c)
	}
}

func TestExhibitionResumeAndCapacity(t *testing.T) {
	m, err := NewManagerWithStore(nil, historyStore(t))
	if err != nil {
		t.Fatal(err)
	}
	s, err := m.Ensure(1, 10)
	if err != nil {
		t.Fatal(err)
	}
	initial, err := m.JoinDevice(s.ID, "guest", "android", "pad")
	if err != nil {
		t.Fatal(err)
	}
	if err := m.SetExhibitionDevice("", s.ID, initial.ID); err != nil {
		t.Fatal(err)
	}
	policy := s.Policy
	policy.MaxViewers = 1
	if err := m.UpdatePolicy(s.ID, policy); err != nil {
		t.Fatal(err)
	}
	next, err := m.JoinDevice(s.ID, "new guest", "android", "pad")
	if err != nil || !next.Exhibition {
		t.Fatal(next, err)
	}
	// Exercise lease expiry without delaying the test by a full heartbeat window.
	err = m.mutate(s.ID, "stream_connection_changed", func(s *RenderSession) error {
		s.Connections[next.ID].ExpiresAt = time.Now().Add(-time.Second)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	before, err := m.Get(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.ResumeConnection(s.ID, next.ID, next.UserID); err != nil {
		t.Fatal(err)
	}
	after, err := m.Get(s.ID)
	if err != nil || after.ControlEpoch <= before.ControlEpoch {
		t.Fatal("expired lease reused its old epoch", err)
	}
	err = m.mutate(s.ID, "stream_connection_changed", func(s *RenderSession) error {
		s.Connections[next.ID].ExpiresAt = time.Now().Add(-time.Second)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.SweepExpired(time.Now()); err != nil {
		t.Fatal(err)
	}
	resumed, err := m.ResumeConnection(s.ID, next.ID, next.UserID)
	if err != nil || !resumed.Exhibition || resumed.Role != "controller" {
		t.Fatal(resumed, err)
	}
}

func TestExhibitionResumeRespectsExplicitControlRevocation(t *testing.T) {
	for _, operation := range []string{"release while active", "release while dormant", "transfer while dormant", "rebind while dormant"} {
		t.Run(operation, func(t *testing.T) {
			m, err := NewManagerWithStore(nil, historyStore(t))
			if err != nil {
				t.Fatal(err)
			}
			s, err := m.Ensure(1, 10)
			if err != nil {
				t.Fatal(err)
			}
			original, err := m.JoinDevice(s.ID, "bound", "android", "pad")
			if err != nil {
				t.Fatal(err)
			}
			if err = m.SetExhibitionDevice("", s.ID, original.ID); err != nil {
				t.Fatal(err)
			}
			pad, err := m.JoinDevice(s.ID, "exhibition", "android", "pad")
			if err != nil || !pad.Exhibition {
				t.Fatal(pad, err)
			}
			if operation == "release while active" {
				if err = m.Release(s.ID); err != nil {
					t.Fatal(err)
				}
			}
			if err = m.mutate(s.ID, "stream_connection_changed", func(s *RenderSession) error {
				s.Connections[pad.ID].ExpiresAt = time.Now().Add(-time.Second)
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if _, err = m.SweepExpired(time.Now()); err != nil {
				t.Fatal(err)
			}
			switch operation {
			case "release while dormant":
				err = m.Release(s.ID)
			case "transfer while dormant", "rebind while dormant":
				other, joinErr := m.JoinDevice(s.ID, "other", "android", "other pad")
				if joinErr != nil {
					t.Fatal(joinErr)
				}
				if operation == "transfer while dormant" {
					current, getErr := m.Get(s.ID)
					if getErr != nil {
						t.Fatal(getErr)
					}
					if err = m.Transfer(s.ID, other.ID, "", current.ControlEpoch); err == nil {
						err = m.Disconnect(s.ID, other.ID)
					}
				} else if err = m.SetExhibitionDevice("pad", s.ID, other.ID); err == nil {
					// Binding the original device again applies to a new open,
					// even if the old connection is still within watch grace.
					bound, joinErr := m.JoinDevice(s.ID, "binding", "android", "pad")
					if joinErr != nil {
						t.Fatal(joinErr)
					}
					err = m.SetExhibitionDevice("other pad", s.ID, bound.ID)
				}
			}
			if err != nil {
				t.Fatal(err)
			}
			resumed, err := m.ResumeConnection(s.ID, pad.ID, pad.UserID)
			if err != nil || resumed.Role != "viewer" || resumed.Exhibition || resumed.Microphone || resumed.MicrophoneLive {
				t.Fatalf("resume restored explicitly revoked input: %#v, %v", resumed, err)
			}
		})
	}
}

func TestExhibitionUnbindRevokesOnlyAutomaticControlAtomically(t *testing.T) {
	st := historyStore(t)
	m, err := NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	first, err := m.Ensure(1, 71)
	if err != nil {
		t.Fatal(err)
	}
	manual, err := m.Ensure(1, 72)
	if err != nil {
		t.Fatal(err)
	}
	join := func(id string) *Connection {
		t.Helper()
		c, err := m.JoinDeviceWithStartup(id, "guest", "android", "pad", true)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	candidate := join(first.ID)
	if err := m.SetExhibitionDevice("", first.ID, candidate.ID); err != nil {
		t.Fatal(err)
	}
	automatic := join(first.ID)
	operator := join(manual.ID)
	session, err := m.Get(manual.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Transfer(manual.ID, operator.ID, operator.ID, session.ControlEpoch); err != nil {
		t.Fatal(err)
	}
	if err := m.Heartbeat(first.ID, automatic.ID, true, true); err != nil {
		t.Fatal(err)
	}
	before, err := m.Get(first.ID)
	if err != nil {
		t.Fatal(err)
	}
	config := m.ExhibitionConfiguration()
	if err := st.DB.Exec("CREATE TRIGGER reject_revocation BEFORE UPDATE ON stream_sessions BEGIN SELECT RAISE(ABORT, 'rejected'); END").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := m.ConfigureExhibitionDevice(config.DeviceID, &config.Revision, "", "", nil); !errors.Is(err, ErrPersistence) {
		t.Fatal(err)
	}
	current, err := m.Get(first.ID)
	if err != nil || current.ControlEpoch != before.ControlEpoch || !current.Connections[automatic.ID].MicrophoneLive {
		t.Fatal("failed save changed live authority", err)
	}
	persisted, err := st.ExhibitionConfiguration()
	if err != nil || persisted != config || m.ExhibitionConfiguration() != config {
		t.Fatal("failed save changed the binding", err)
	}
	if err := st.DB.Exec("DROP TRIGGER reject_revocation").Error; err != nil {
		t.Fatal(err)
	}
	select {
	case <-m.Changes():
	default:
		t.Fatal("expected earlier changes")
	}
	if _, err := m.ConfigureExhibitionDevice(config.DeviceID, &config.Revision, "", "", nil); err != nil {
		t.Fatal(err)
	}
	select {
	case <-m.Changes():
	default:
		t.Fatal("revocation did not signal the media publisher")
	}
	for _, check := range []func(string) (*RenderSession, error){
		m.Get,
		func(id string) (*RenderSession, error) {
			row, err := st.GetStreamSession(id)
			if err != nil {
				return nil, err
			}
			return fromRecord(*row)
		},
	} {
		after, err := check(first.ID)
		if err != nil {
			t.Fatal(err)
		}
		c := after.Connections[automatic.ID]
		if after.ControllerConnectionID != "" || after.ControlEpoch <= before.ControlEpoch ||
			c.Role != "viewer" || c.Exhibition || c.ExhibitionStartup != nil || c.Microphone || c.MicrophoneLive {
			t.Fatal("old automatic grant survived unbinding", after)
		}
		other, err := check(manual.ID)
		if err != nil || other.ControllerConnectionID != operator.ID {
			t.Fatal("unbinding changed manual authority", err)
		}
	}
}

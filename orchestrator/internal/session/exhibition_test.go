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
	settings.Startup = model.ExhibitionStartup{MutePlayback: true}
	if _, err := m.ConfigureExhibitionDevice(saved.DeviceID, &saved.Revision, "", "", &settings); err != nil {
		t.Fatal(err)
	}
	active, err := m.Get(s.ID)
	if err != nil || active.Connections[pad.ID].ExhibitionStartup == nil ||
		*active.Connections[pad.ID].ExhibitionStartup != saved.Startup {
		t.Fatal("editing startup settings changed an active grant", err)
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

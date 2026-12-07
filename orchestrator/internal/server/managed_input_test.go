package server

import (
	"testing"
	"time"

	"github.com/stream-kit/orchestrator/internal/config"
	"github.com/stream-kit/orchestrator/internal/mediacontrol"
	"github.com/stream-kit/orchestrator/internal/session"
)

func TestManagedInputRequiresCurrentControllerAndConfirmedTarget(t *testing.T) {
	seat := config.ManagedInputSeat{HostID: 1, AppID: 2, CaptureDeviceID: "capture"}
	now := time.Now()
	c := &session.Connection{Role: "controller", State: "connected", ExpiresAt: now.Add(time.Minute), Microphone: true, MicrophoneLive: true}
	r := &session.RenderSession{ID: "seat", HostID: 1, AppID: 2, Revision: 3, ControllerConnectionID: "controller", Connections: map[string]*session.Connection{"controller": c}}
	r.Audio.MicrophoneEnabled = true
	r.Audio.Target = session.AudioTarget{CaptureDeviceID: "capture", Mode: "local", Epoch: 7}
	seen := mediacontrol.SessionObservation{SessionID: r.ID, Revision: 3, UpstreamActive: true, MicrophoneTarget: mediacontrol.TargetObservation{Epoch: 7, State: "device_open", Device: &mediacontrol.TargetDeviceStatus{DeviceOpen: true}}}
	snapshot := mediacontrol.Overview{SampledAt: now.UnixMilli(), Sessions: []*session.RenderSession{r}}
	snapshot.Media.LeaseValid = true
	snapshot.Media.ObservationsValid = true
	snapshot.Media.Observations = map[string]mediacontrol.SessionObservation{r.ID: seen}
	check := func(want string) {
		t.Helper()
		if got := managedInputState(seat, snapshot); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	}
	check("on")
	c.MicrophoneLive = false
	check("opening")
	c.Microphone = false
	check("off")
	c.Microphone = true
	c.MicrophoneLive = true
	snapshot.Media.ObservationsValid = false
	check("unavailable")
	snapshot.Media.ObservationsValid = true
	r.Audio.Target.Epoch++
	check("unavailable")
	r.Audio.Target.Epoch--
	r.Audio.Target.CaptureDeviceID = "another-seat"
	check("unavailable")
	r.Audio.Target.CaptureDeviceID = "capture"
	c.ExpiresAt = now.Add(-time.Second)
	check("off")
	c.ExpiresAt = now.Add(time.Minute)
	r.AppID++
	check("off")
}

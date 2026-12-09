package server

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stream-kit/orchestrator/internal/config"
	"github.com/stream-kit/orchestrator/internal/mediacontrol"
	"github.com/stream-kit/orchestrator/internal/session"
	"github.com/stream-kit/orchestrator/internal/store"
	"go.uber.org/zap"
)

func TestManagedClientAdmissionAndAuthorityBoundaries(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request mediacontrol.Envelope
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		ack := mediacontrol.Acknowledgement{SchemaVersion: 2, StateIssuedAt: request.IssuedAt, ObservedAt: time.Now().UnixMilli(), Sessions: []mediacontrol.SessionObservation{}}
		for _, item := range request.Sessions {
			ack.Sessions = append(ack.Sessions, mediacontrol.SessionObservation{SessionID: item.ID, Revision: item.Revision, MicrophoneTarget: mediacontrol.TargetObservation{Epoch: item.Audio.Target.Epoch, State: "idle"}})
		}
		body, _ := json.Marshal(ack)
		mac := hmac.New(sha256.New, []byte("media-secret"))
		mac.Write([]byte(mediacontrol.ObservationSigningContext))
		mac.Write(body)
		w.Header().Set("X-Stream-Observation-Signature", hex.EncodeToString(mac.Sum(nil)))
		_, _ = w.Write(body)
	}))
	defer gateway.Close()
	cfg := &config.Config{Server: config.ServerConfig{Username: "admin", Password: "test-password", JWTSecret: "management-secret", MediaTicketSecret: "media-secret"}, MoonlightWeb: config.MoonlightWebConfig{BaseURL: gateway.URL}}
	st, err := store.New(filepath.Join(t.TempDir(), "sessions.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	manager, err := session.NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	server := New(cfg, nil, nil, nil, nil, manager, zap.NewNop())
	request := func(method, path, token string, body any, status int, deviceProof ...string) map[string]any {
		t.Helper()
		encoded, _ := json.Marshal(body)
		req := httptest.NewRequest(method, path, bytes.NewReader(encoded))
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if len(deviceProof) != 0 {
			req.Header.Set("X-StreamKit-Device", deviceProof[0])
		}
		rec := httptest.NewRecorder()
		server.Engine.ServeHTTP(rec, req)
		if rec.Code != status {
			t.Fatalf("%s %s: status %d, want %d; %s", method, path, rec.Code, status, rec.Body.String())
		}
		var result struct {
			Data map[string]any `json:"data"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &result)
		return result.Data
	}
	login := request("POST", "/api/v1/login", "", map[string]string{"username": "admin", "password": "test-password"}, 200)
	admin := login["token"].(string)
	request("POST", "/api/v1/stream-invitations", "", map[string]int{"host_id": 1, "app_id": 2}, 401)
	request("GET", "/api/v1/config?token="+admin, "", nil, 401)
	request("POST", "/api/v1/gateway-configuration/apply", "", nil, 401)
	request("GET", "/api/v1/render-nodes", "", nil, 401)
	request("GET", "/api/v1/render-nodes/primary/audio-devices", "", nil, 401)
	request("GET", "/api/v1/render-nodes", admin, nil, 200)
	request("GET", "/api/v1/render-nodes/unknown/audio-devices", admin, nil, 404)
	invitation := request("POST", "/api/v1/stream-invitations", admin, map[string]int{"host_id": 1, "app_id": 2}, 200)["invitation"].(string)
	managed := manager.List()[0]
	if err := manager.UpdateAudioTarget(managed.ID, managed.Audio.Target.Epoch, session.AudioTarget{Mode: "local", RenderDeviceID: "private-render", CaptureDeviceID: "private-capture"}); err != nil {
		t.Fatal(err)
	}
	request("POST", "/api/v1/client-sessions/join", admin, nil, 401)
	request("GET", "/api/v1/config", invitation, nil, 401)
	// The shared public link, the Android label and the public device fingerprint
	// each remain insufficient to take a bound tablet's control.
	request("PUT", "/api/v1/exhibition-device", invitation, nil, 401)
	raw := sha256.Sum256([]byte(t.Name()))
	proof := base64.RawURLEncoding.EncodeToString(raw[:])
	body := map[string]string{"client_type": "android"}
	join := func(credential string) map[string]any {
		return request("POST", "/api/v1/client-sessions/join", invitation, body, 200, credential)["connection"].(map[string]any)
	}
	device := join(proof)
	digest := sha256.Sum256(raw[:])
	if device["device_id"] != hex.EncodeToString(digest[:]) || device["role"] != "viewer" {
		t.Fatal("unexpected device admission")
	}
	bound := request("PUT", "/api/v1/exhibition-device", admin, map[string]string{"expected_device_id": "", "session_id": managed.ID, "connection_id": device["connection_id"].(string)}, 200)
	if c := join(base64.RawURLEncoding.EncodeToString(digest[:])); c["role"] != "viewer" {
		t.Fatal("public fingerprint granted control")
	}
	auto := join(proof)
	if auto["role"] != "controller" || auto["exhibition"] != true {
		t.Fatal("bound device not restored")
	}
	settings := map[string]any{
		"expected_device_id": bound["device_id"], "expected_revision": bound["revision"],
		"settings": map[string]any{"name": " Lenovo Pad ", "auto_microphone": false, "mute_playback": true},
	}
	configured := request("PUT", "/api/v1/exhibition-device", admin, settings, 200)
	if configured["name"] != "Lenovo Pad" {
		t.Fatal(configured)
	}
	request("PUT", "/api/v1/exhibition-device", admin, settings, 409)
	if c := join(proof); c["role"] != "viewer" || c["exhibition"] != nil || c["exhibition_startup"] != nil {
		t.Fatal("legacy client received an unsupported startup policy", c)
	}
	retained, err := manager.Get(managed.ID)
	if err != nil || retained.ControllerConnectionID != auto["connection_id"].(string) {
		t.Fatal("legacy retry replaced the current controller", err)
	}
	options := map[string]any{"client_type": "android", "supports_startup_preferences": true}
	admitted := request("POST", "/api/v1/client-sessions/join", invitation, options, 200, proof)
	controller := admitted["connection"].(map[string]any)
	startup, found := controller["exhibition_startup"].(map[string]any)
	if controller["role"] != "controller" || !found || startup["auto_microphone"] != false || startup["mute_playback"] != true {
		t.Fatal(controller)
	}
	guest := request("POST", "/api/v1/client-sessions/join", invitation, options, 200)["connection"].(map[string]any)
	if guest["role"] != "viewer" || guest["exhibition_startup"] != nil {
		t.Fatal(guest)
	}
	currentControl, err := manager.Get(managed.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := manager.Transfer(managed.ID, guest["connection_id"].(string), controller["connection_id"].(string), currentControl.ControlEpoch); err != nil {
		t.Fatal(err)
	}
	previous := request("POST", "/api/v1/client-sessions/"+managed.ID+"/connections/"+controller["connection_id"].(string)+"/heartbeat",
		admitted["connection_token"].(string), map[string]bool{"microphone": true, "microphone_live": true}, 200)["connection"].(map[string]any)
	if previous["role"] != "viewer" || previous["exhibition_startup"] != nil || previous["microphone_live"] != false {
		t.Fatal("previous controller kept startup or microphone authority", previous)
	}
	request("PUT", "/api/v1/exhibition-device", admin, map[string]string{"expected_device_id": device["device_id"].(string)}, 200)
	if err := manager.Release(managed.ID); err != nil {
		t.Fatal(err)
	}
	managed, err = manager.Get(managed.ID)
	if err != nil {
		t.Fatal(err)
	}
	before := len(managed.Connections)
	request("POST", "/api/v1/client-sessions/join", invitation, map[string]string{"client_type": "administrator"}, 400)
	after, _ := manager.Get(managed.ID)
	if len(after.Connections) != before {
		t.Fatal("invalid client metadata created a connection")
	}
	a := request("POST", "/api/v1/client-sessions/join", invitation, map[string]string{"user_id": "admin", "client_type": "android"}, 200)
	if _, exposed := a["audio"].(map[string]any)["target"]; exposed {
		t.Fatal("viewer received native endpoint topology")
	}
	b := request("POST", "/api/v1/client-sessions/join", invitation, nil, 200)
	token := a["connection_token"].(string)
	sid := a["session_id"].(string)
	ac := a["connection"].(map[string]any)
	if ac["client_type"] != "android" || b["connection"].(map[string]any)["client_type"] != "unknown" {
		t.Fatal("client type metadata was not retained or legacy join broke")
	}
	aid := ac["connection_id"].(string)
	bid := b["connection"].(map[string]any)["connection_id"].(string)
	if !strings.HasPrefix(ac["user_id"].(string), "guest:") || ac["role"] != "viewer" {
		t.Fatal("client supplied trusted identity")
	}
	prefix := "/api/v1/client-sessions/" + sid + "/connections/"
	request("GET", "/api/v1/config", token, nil, 401)
	request("GET", "/api/v1/render-nodes", token, nil, 401)
	request("GET", "/api/v1/render-nodes/primary/audio-devices", token, nil, 401)
	request("POST", "/api/v1/gateway-configuration/apply", token, nil, 401)
	request("POST", "/api/v1/stream-sessions/"+sid+"/controller/"+aid, token, nil, 401)
	request("PATCH", "/api/v1/stream-sessions/"+sid+"/audio-target", token, nil, 401)
	request("GET", prefix+bid, token, nil, 401)
	request("DELETE", prefix+bid, token, nil, 401)
	request("POST", prefix+bid+"/ticket", token, nil, 401)
	request("GET", prefix+aid, invitation, nil, 401)
	current := request("GET", prefix+aid, token, nil, 200)
	if _, ok := current["connections"]; ok {
		t.Fatal("client response leaked other clients")
	}
	managementHeartbeat := "/api/v1/stream-sessions/" + sid + "/connections/" + aid + "/heartbeat"
	for _, epoch := range []any{0, -1, nil, "1"} {
		payload := map[string]any{"control_epoch": epoch}
		request("POST", prefix+aid+"/heartbeat", token, payload, 400)
		request("POST", managementHeartbeat, admin, payload, 400)
	}
	heartbeat := request("POST", prefix+aid+"/heartbeat", token, map[string]bool{"microphone": true, "microphone_live": true}, 200)
	if heartbeat["connection"].(map[string]any)["microphone_live"] != false {
		t.Fatal("viewer became live controller")
	}
	token = heartbeat["connection_token"].(string)
	ticket := request("POST", prefix+aid+"/ticket", token, nil, 200)["ticket"].(string)
	request("GET", prefix+aid, ticket, nil, 401)
	observed, _ := manager.Get(sid)
	if err := manager.Transfer(sid, aid, "", observed.ControlEpoch); err != nil {
		t.Fatal(err)
	}
	control, _ := manager.Get(sid)
	report := map[string]any{"microphone": false, "microphone_live": false, "control_epoch": observed.ControlEpoch}
	request("POST", managementHeartbeat, admin, report, 200)
	heartbeat = request("POST", prefix+aid+"/heartbeat", token, report, 200)
	if heartbeat["control_epoch"] != float64(control.ControlEpoch) || heartbeat["connection"].(map[string]any)["microphone"] != true {
		t.Fatal("stale microphone report replaced current observation or returned obsolete authority")
	}
	if heartbeat["connection"].(map[string]any)["role"] != "controller" {
		t.Fatal("authoritative role not propagated")
	}
	request("DELETE", "/api/v1/stream-sessions/"+sid+"/connections/"+aid, admin, nil, 200)
	request("POST", prefix+aid+"/heartbeat", token, map[string]bool{}, 410)
	request("POST", prefix+aid+"/ticket", token, nil, 410)
	if err := manager.SetState(sid, session.StateStopped); err != nil {
		t.Fatal(err)
	}
	request("POST", "/api/v1/client-sessions/join", invitation, nil, 400)
}

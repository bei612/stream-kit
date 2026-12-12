package handlers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"github.com/gin-gonic/gin"
	"github.com/stream-kit/orchestrator/internal/model"
	"github.com/stream-kit/orchestrator/internal/session"
	"github.com/stream-kit/orchestrator/internal/store"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type watchLaunchFunc func(string) (string, error)

func (f watchLaunchFunc) LaunchApp(id string) (string, error) { return f(id) }

func TestWatchManagementKeepsExistingCapabilityOnConfiguredOrigin(t *testing.T) {
	st, err := store.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateApp(&model.App{ID: "app-a", Name: "Example"}); err != nil {
		t.Fatal(err)
	}
	key, err := st.PublishWatchLink("app-a", false)
	if err != nil {
		t.Fatal(err)
	}
	const stable = "https://render.local:9000"
	for _, address := range []string{"https://192.168.3.66:9000", "https://192.168.4.27:9000"} {
		h := NewWatchHandler(st, nil, nil, stable)
		router := gin.New()
		router.GET("/apps/:app_id/watch-link", h.Manage)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest("GET", address+"/apps/app-a/watch-link", nil))
		var result struct {
			Data struct {
				Enabled      bool   `json:"enabled"`
				Path         string `json:"path"`
				StableOrigin string `json:"stable_origin"`
			} `json:"data"`
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || !result.Data.Enabled ||
			result.Data.Path != "/watch#key="+key || result.Data.StableOrigin != stable {
			t.Fatal("the management response did not preserve the configured origin and watch capability")
		}
	}
}

func TestWatchRejoinRequiresSameDeviceAndLiveWatchLink(t *testing.T) {
	st, err := store.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateApp(&model.App{ID: "app-a", Name: "A"}); err != nil {
		t.Fatal(err)
	}
	key, err := st.PublishWatchLink("app-a", false)
	if err != nil {
		t.Fatal(err)
	}
	m := session.NewManager(nil)
	sh := NewSessionHandler(m, []byte("media"))
	sh.SyncMedia = func(context.Context) error { return nil }
	clients := NewClientSessionHandler(sh, []byte("test"))
	calls := 0
	h := NewWatchHandler(st, watchLaunchFunc(func(string) (string, error) { calls++; return "8080/stream.html?hostId=7&appId=8", nil }), clients, "")
	router := gin.New()
	router.POST("/open", h.Open)
	router.POST("/join", clients.Join)
	router.POST("/rejoin", h.Rejoin)
	request := func(path, token, device, body string, want int) ClientConnectionState {
		t.Helper()
		r := httptest.NewRequest("POST", path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("X-StreamKit-Device", device)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s status %d", path, w.Code)
		}
		var response struct {
			Data ClientConnectionState `json:"data"`
		}
		if want == 200 && path == "/open" {
			var invite struct {
				Data ViewingInvitation `json:"data"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &invite); err != nil {
				t.Fatal(err)
			}
			return ClientConnectionState{ConnectionToken: invite.Data.Invitation}
		}
		if want == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
				t.Fatal(err)
			}
		}
		return response.Data
	}
	device := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	inv := request("/open", key, "", "", 200)
	joined := request("/join", inv.ConnectionToken, device, `{"client_type":"android"}`, 200)
	body := `{"session_id":"` + joined.SessionID + `","connection_id":"` + joined.Connection.ID + `"}`
	if n, err := m.SweepExpired(time.Now().Add(24 * time.Hour)); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	request("/rejoin", key, "", body, 401)
	request("/rejoin", key, "B"+device[1:], body, 410)
	request("/rejoin", joined.ConnectionToken, device, body, 401)
	result := request("/rejoin", key, device, body, 200)
	if result.Connection.ID != joined.Connection.ID || result.Connection.Role != "viewer" {
		t.Fatal("unexpected new authority")
	}
	next, err := st.PublishWatchLink("app-a", true)
	if err != nil {
		t.Fatal(err)
	}
	request("/rejoin", key, device, body, 401)
	request("/rejoin", next, device, body, 410)
	if calls != 1 {
		t.Fatal("rejoin launched app")
	}
}

func TestWatchOpenUsesScopedViewerAdmissionAndRevocation(t *testing.T) {
	st, err := store.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	st.CreateApp(&model.App{ID: "app-a", Name: "A", Args: "--demo saved"})
	key, err := st.PublishWatchLink("app-a", false)
	if err != nil {
		t.Fatal(err)
	}
	manager := session.NewManager(nil)
	sh := NewSessionHandler(manager, []byte("test media key"))
	sh.SyncMedia = func(context.Context) error { return nil }
	clients := NewClientSessionHandler(sh, []byte("test management key"))
	calls := 0
	rotateDuringLaunch := false
	h := NewWatchHandler(st, watchLaunchFunc(func(id string) (string, error) {
		calls++
		if id != "app-a" {
			t.Fatal("wrong application")
		}
		if rotateDuringLaunch {
			st.PublishWatchLink(id, true)
		}
		return "8080/stream.html?hostId=7&appId=8", nil
	}), clients, "")
	router := gin.New()
	router.POST("/open", h.Open)
	router.POST("/join", clients.Join)
	request := func(path, token string, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("POST", path, nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
		return w
	}
	request("/open", "invalid", 401)
	if calls != 0 {
		t.Fatal("invalid link launched app")
	}
	opened := request("/open?args=attacker&appId=99", key, 200)
	if opened.Header().Get("X-Stream-Port") != "8080" {
		t.Fatal("missing gateway port")
	}
	var invitation struct {
		Data ViewingInvitation `json:"data"`
	}
	json.Unmarshal(opened.Body.Bytes(), &invitation)
	if invitation.Data.HostID != 7 || invitation.Data.AppID != 8 {
		t.Fatal("query changed link target")
	}
	joined := request("/join", invitation.Data.Invitation, 200)
	var conn struct {
		Data ClientConnectionState `json:"data"`
	}
	json.Unmarshal(joined.Body.Bytes(), &conn)
	if conn.Data.Connection == nil || conn.Data.Connection.Role != "viewer" {
		t.Fatal("link granted control")
	}
	if _, err := VerifyJWT(key, []byte("test management key")); err == nil {
		t.Fatal("watch capability accepted as management token")
	}
	request("/join", key, 401)
	saved, _ := st.GetApp("app-a")
	if saved.Args != "--demo saved" {
		t.Fatal("viewer changed startup arguments")
	}
	request("/open", key, 200) // repeat use has no one-shot semantics
	rotateDuringLaunch = true
	request("/open", key, 401)
	before := calls
	request("/open", key, 401)
	if calls != before {
		t.Fatal("revoked link launched app")
	}
}

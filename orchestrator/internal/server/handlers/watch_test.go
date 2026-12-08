package handlers

import (
	"context"
	"encoding/json"
	"github.com/gin-gonic/gin"
	"github.com/stream-kit/orchestrator/internal/model"
	"github.com/stream-kit/orchestrator/internal/session"
	"github.com/stream-kit/orchestrator/internal/store"
	"net/http/httptest"
	"strings"
	"testing"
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
	router.Use(StreamRequestAudit(st, nil))
	const openRoute = "/api/v1/watch/open"
	router.POST(openRoute, h.Open)
	router.POST("/join", clients.Join)
	request := func(path, token string, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("POST", path, nil)
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("User-Agent", "StreamKit-Android/do-not-store-this-user-agent")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
		return w
	}
	request(openRoute, "invalid", 401)
	if calls != 0 {
		t.Fatal("invalid link launched app")
	}
	opened := request(openRoute+"?args=attacker&appId=99", key, 200)
	entries, err := st.QueryLogs(store.LogQuery{Operation: "watch_open"})
	if err != nil || len(entries.Items) != 2 {
		t.Fatalf("missing open audit: %v", err)
	}
	valid, rejected := entries.Items[0], entries.Items[1]
	if valid.TargetID != "app-a" || valid.Result != "success" || !strings.Contains(valid.Message, "Android 客户端 · HTTP 200") ||
		rejected.Result != "failure" || rejected.TargetType != "request" || !strings.Contains(rejected.Message, "WATCH_LINK_INVALID") {
		t.Fatal("open audit did not distinguish the confirmed app and the rejected request")
	}
	auditJSON, _ := json.Marshal(entries)
	for _, secret := range []string{key, "do-not-store-this-user-agent", "attacker", "/api/v1/watch/open"} {
		if strings.Contains(string(auditJSON), secret) {
			t.Fatal("open audit contains raw request data")
		}
	}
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
	request(openRoute, key, 200) // repeat use has no one-shot semantics
	rotateDuringLaunch = true
	request(openRoute, key, 401)
	before := calls
	request(openRoute, key, 401)
	if calls != before {
		t.Fatal("revoked link launched app")
	}
}

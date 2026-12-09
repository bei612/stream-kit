package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stream-kit/orchestrator/internal/identity"
	"github.com/stream-kit/orchestrator/internal/session"
	"github.com/stream-kit/orchestrator/internal/store"
)

func TestRemoteStopRequiresCurrentControllerAndControlEpoch(t *testing.T) {
	m := session.NewManager(nil)
	s, err := m.Ensure(1, 2)
	if err != nil {
		t.Fatal(err)
	}
	a, err := m.AddClientConnection(s.ID, "pad", "android")
	if err != nil {
		t.Fatal(err)
	}
	b, err := m.AddClientConnection(s.ID, "browser", "web")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.ObserveNativeRuntime(1, 2, "owned-generation", time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := m.Claim(s.ID, a.ID); err != nil {
		t.Fatal(err)
	}
	first, _ := m.Get(s.ID)
	h := NewSessionHandler(m, []byte("secret"))
	h.StopFromController = func(_ context.Context, id, peer string, epoch uint64) (bool, error) {
		if _, err := m.BeginControllerStop(id, peer, epoch); err != nil {
			return false, err
		}
		return true, m.CompleteStop(id)
	}
	client := NewClientSessionHandler(h, []byte("secret"))
	st, err := store.New(filepath.Join(t.TempDir(), "audit.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	router := gin.New()
	router.Use(StreamRequestAudit(st, nil))
	const route = "/api/v1/client-sessions/:session_id/connections/:connection_id"
	router.POST(route+"/stop", client.Authorize(), client.StopRemote)
	router.GET(route, client.Authorize(), client.Current)
	do := func(method string, conn *session.Connection, tokenPeer *session.Connection, epoch uint64) *httptest.ResponseRecorder {
		t.Helper()
		url := "/api/v1/client-sessions/" + s.ID + "/connections/" + conn.ID
		body := strings.NewReader("")
		if method == http.MethodPost {
			url += "/stop"
			body = strings.NewReader(fmt.Sprintf(`{"expected_epoch":%d}`, epoch))
		}
		req := httptest.NewRequest(method, url, body)
		req.Header.Set("Content-Type", "application/json")
		now := time.Now()
		token := identity.Sign(identity.Connection, identity.Claims{
			Subject: tokenPeer.UserID, SessionID: s.ID, ConnectionID: tokenPeer.ID,
			IssuedAt: now.Unix(), ExpiresAt: now.Add(time.Minute).Unix(),
		}, client.connectionKey)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	check := func(rec *httptest.ResponseRecorder, code int, text string) {
		t.Helper()
		if rec.Code != code || !strings.Contains(rec.Body.String(), text) {
			t.Fatalf("got HTTP %d %s, want %d containing %s", rec.Code, rec.Body.String(), code, text)
		}
	}
	check(do(http.MethodGet, a, a, 0), 200, `"can_stop_remote":true`)
	if strings.Contains(do(http.MethodGet, b, b, 0).Body.String(), "can_stop_remote") {
		t.Fatal("viewer was offered a remote stop")
	}
	check(do(http.MethodPost, a, b, first.ControlEpoch), 401, "CONNECTION_UNAUTHORIZED")
	check(do(http.MethodPost, b, b, first.ControlEpoch), 409, "SESSION_CONFLICT")
	if err := m.Transfer(s.ID, b.ID, a.ID, first.ControlEpoch); err != nil {
		t.Fatal(err)
	}
	second, _ := m.Get(s.ID)
	check(do(http.MethodPost, a, a, first.ControlEpoch), 409, "SESSION_CONFLICT")
	check(do(http.MethodPost, b, b, first.ControlEpoch), 409, "SESSION_CONFLICT")
	check(do(http.MethodGet, b, b, 0), 200, `"can_stop_remote":true`)
	check(do(http.MethodPost, b, b, second.ControlEpoch), 200, `"state":"stopped"`)
	check(do(http.MethodPost, b, b, second.ControlEpoch), 410, "CONNECTION_TERMINATED")
	records, err := st.QueryLogs(store.LogQuery{Operation: "controller_stop"})
	if err != nil || len(records.Items) != 6 {
		t.Fatalf("unexpected controller stop audit count: %v", err)
	}
	counts := map[int]int{}
	for _, record := range records.Items {
		var detail struct {
			Status       int    `json:"http_status"`
			ConnectionID string `json:"connection_id"`
		}
		if err := json.Unmarshal([]byte(record.Detail), &detail); err != nil {
			t.Fatal(err)
		}
		counts[detail.Status]++
		if detail.Status == 401 {
			if record.TargetType != "request" || detail.ConnectionID != "" || !strings.Contains(record.Message, "CONNECTION_UNAUTHORIZED") {
				t.Fatal("unauthorized request attributed to a connection")
			}
		} else if record.TargetType != "session" || record.TargetID != s.ID || (detail.ConnectionID != a.ID && detail.ConnectionID != b.ID) {
			t.Fatal("authenticated stop missing session or connection attribution")
		}
		if (record.Result == "success") != (detail.Status == 200) {
			t.Fatal("incorrect stop request outcome")
		}
	}
	if counts[401] != 1 || counts[409] != 3 || counts[200] != 1 || counts[410] != 1 {
		t.Fatal("incorrect stop request audit", counts)
	}
	after, _ := m.Get(s.ID)
	if after.State != session.StateStopped || len(after.Connections) != 0 {
		t.Fatal("remote stop did not fence the shared generation")
	}
}

func TestClientResumeCredentialIsolationAndExplicitRevocation(t *testing.T) {
	st, err := store.New(filepath.Join(t.TempDir(), "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m, err := session.NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	s, err := m.Ensure(1, 2)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := m.AddConnection(s.ID, "owner")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.SweepExpired(time.Now().Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	// Classification and recovery must survive a real persistence round trip.
	m, err = session.NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	h := NewSessionHandler(m, []byte("secret"))
	client := NewClientSessionHandler(h, []byte("secret"))
	r := gin.New()
	route := "/:session_id/connections/:connection_id"
	r.POST(route+"/resume", client.Resume)
	r.DELETE(route, client.Authorize(), h.Disconnect)
	r.GET(route, client.Authorize(), client.Current)
	now := time.Now()
	claims := identity.Claims{Subject: "owner", SessionID: s.ID, ConnectionID: conn.ID, IssuedAt: now.Unix(), ExpiresAt: now.Add(time.Minute).Unix()}
	valid := identity.Sign(identity.Connection, claims, client.connectionKey)
	request := func(method, suffix, token string, want int, wantCode ...string) {
		t.Helper()
		req := httptest.NewRequest(method, "/"+s.ID+"/connections/"+conn.ID+suffix, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res := httptest.NewRecorder()
		r.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("%s %s: got %d want %d: %s", method, suffix, res.Code, want, res.Body.String())
		}
		if len(wantCode) > 0 {
			var response struct {
				Code string `json:"code"`
			}
			if err := json.Unmarshal(res.Body.Bytes(), &response); err != nil || response.Code != wantCode[0] {
				t.Fatalf("%s %s: expected %s: %s", method, suffix, wantCode[0], res.Body.String())
			}
		}
		if want == http.StatusOK && suffix == "/resume" {
			var response struct {
				Data struct {
					Revision     *uint64 `json:"revision"`
					ControlEpoch *uint64 `json:"control_epoch"`
					WatchGraceMS int64   `json:"watch_grace_ms"`
				} `json:"data"`
			}
			if err := json.Unmarshal(res.Body.Bytes(), &response); err != nil {
				t.Fatal(err)
			}
			current, err := m.Get(s.ID)
			if err != nil {
				t.Fatal(err)
			}
			if response.Data.Revision == nil || response.Data.ControlEpoch == nil ||
				*response.Data.Revision != current.Revision || *response.Data.ControlEpoch != current.ControlEpoch ||
				response.Data.WatchGraceMS != session.WatchGrace.Milliseconds() {
				t.Fatalf("resume omitted or changed authoritative versions: %s", res.Body.String())
			}
		}
	}
	request(http.MethodGet, "", valid, 410, "CONNECTION_LEASE_EXPIRED")
	request(http.MethodPost, "/resume", identity.Sign(identity.Invitation, claims, client.invitationKey), 401)
	wrong := claims
	wrong.ConnectionID = "other"
	request(http.MethodPost, "/resume", identity.Sign(identity.Connection, wrong, client.connectionKey), 401)
	wrong = claims
	wrong.Subject = "other"
	request(http.MethodPost, "/resume", identity.Sign(identity.Connection, wrong, client.connectionKey), 410, "CONNECTION_TERMINATED")
	wrong = claims
	wrong.ExpiresAt = now.Add(-time.Second).Unix()
	request(http.MethodPost, "/resume", identity.Sign(identity.Connection, wrong, client.connectionKey), 401)
	request(http.MethodPost, "/resume", valid, 200)
	if _, err := m.SweepExpired(time.Now().Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	request(http.MethodDelete, "", valid, 200)
	request(http.MethodGet, "", valid, 410, "CONNECTION_TERMINATED")
	request(http.MethodPost, "/resume", valid, 410, "CONNECTION_TERMINATED")
}

func TestClientStoppedGenerationCannotResumeOrAffectReplacement(t *testing.T) {
	st, err := store.New(filepath.Join(t.TempDir(), "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m, err := session.NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	s, err := m.Ensure(1, 2)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := m.AddConnection(s.ID, "owner")
	if err != nil {
		t.Fatal(err)
	}
	h := NewSessionHandler(m, []byte("secret"))
	client := NewClientSessionHandler(h, []byte("secret"))
	r := gin.New()
	route := "/:session_id/connections/:connection_id"
	r.POST(route+"/heartbeat", client.Authorize(), client.Heartbeat)
	r.POST(route+"/resume", client.Resume)
	r.DELETE(route, client.Authorize(), h.Disconnect)
	now := time.Now()
	token := identity.Sign(identity.Connection, identity.Claims{Subject: "owner", SessionID: s.ID, ConnectionID: conn.ID, IssuedAt: now.Unix(), ExpiresAt: now.Add(time.Minute).Unix()}, client.connectionKey)
	assertTerminal := func() {
		t.Helper()
		for _, command := range []struct{ method, suffix string }{{http.MethodPost, "/heartbeat"}, {http.MethodPost, "/resume"}, {http.MethodDelete, ""}} {
			req := httptest.NewRequest(command.method, "/"+s.ID+"/connections/"+conn.ID+command.suffix, nil)
			req.Header.Set("Authorization", "Bearer "+token)
			res := httptest.NewRecorder()
			r.ServeHTTP(res, req)
			var response struct {
				Code string `json:"code"`
			}
			if err := json.Unmarshal(res.Body.Bytes(), &response); err != nil || res.Code != http.StatusGone || response.Code != "CONNECTION_TERMINATED" {
				t.Fatalf("%s %s must reject the terminal generation: %d %s", command.method, command.suffix, res.Code, res.Body.String())
			}
		}
	}
	id, err := m.BeginStop(1, 2)
	if err != nil {
		t.Fatal(err)
	}
	assertTerminal()
	if err := m.CompleteStop(id); err != nil {
		t.Fatal(err)
	}
	assertTerminal()
	fresh, err := m.Ensure(1, 2)
	if err != nil {
		t.Fatal(err)
	}
	freshConn, err := m.AddConnection(fresh.ID, "replacement")
	if err != nil {
		t.Fatal(err)
	}
	assertTerminal()
	current, err := m.Get(fresh.ID)
	if err != nil || fresh.ID == s.ID || current.Connections[freshConn.ID] == nil {
		t.Fatal("old credentials changed the replacement generation", err)
	}
}

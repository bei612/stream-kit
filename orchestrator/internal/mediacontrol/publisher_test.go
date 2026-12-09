package mediacontrol

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stream-kit/orchestrator/internal/session"
	"github.com/stream-kit/orchestrator/internal/store"
	"go.uber.org/zap"
	"gorm.io/gorm"
)

func TestCrossLanguageContract(t *testing.T) {
	body, err := os.ReadFile("../../../contracts/media-state/v3.fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	body = bytes.TrimSpace(body)
	var envelope Envelope
	if err = json.Unmarshal(body, &envelope); err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(envelope)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(body, encoded) {
		t.Fatal("Go contract diverged from shared fixture")
	}
	mac := hmac.New(sha256.New, []byte("contract-test-secret"))
	mac.Write([]byte(SigningContext))
	mac.Write(body)
	if hex.EncodeToString(mac.Sum(nil)) != "2b8c56013f7b57c5e7b6b570b43cf617d9aa80b2171e1476a6756ac912ca8c88" {
		t.Fatal("wire signature changed")
	}
}

func TestProjectSessionsRetainsExistingViewerWithoutControl(t *testing.T) {
	deadline := time.UnixMilli(1700000015000)
	peer := &session.Connection{ID: "pad", ExpiresAt: deadline}
	current := &session.RenderSession{State: session.StateRunning, ID: "app", Revision: 3, ControlEpoch: 2,
		ControllerConnectionID: peer.ID, Connections: map[string]*session.Connection{peer.ID: peer}}
	project := func(at time.Time) Session {
		t.Helper()
		return projectSessions([]*session.RenderSession{current}, at.UnixMilli())[0]
	}
	check := func(at time.Time, controller string) {
		t.Helper()
		got := project(at)
		wantPeer := Connection{ID: peer.ID, ExpiresAt: deadline.UnixMilli(), WatchExpiresAt: deadline.Add(session.WatchGrace).UnixMilli()}
		if got.ControllerID != controller || len(got.Connections) != 1 || got.Connections[0] != wantPeer {
			t.Fatalf("incorrect projection at %s: controller=%q peers=%#v", at, got.ControllerID, got.Connections)
		}
	}
	check(deadline.Add(-time.Millisecond), peer.ID)
	check(deadline, "")

	delete(current.Connections, peer.ID)
	current.Resumable = map[string]*session.Connection{peer.ID: peer}
	current.ControllerConnectionID = ""
	current.ControlEpoch++
	check(deadline.Add(session.WatchGrace-time.Millisecond), "")
	if got := project(deadline.Add(session.WatchGrace)); len(got.Connections) != 0 {
		t.Fatalf("watching persisted after the deadline: %#v", got.Connections)
	}

	current.State = session.StateStopping
	if got := projectSessions([]*session.RenderSession{current}, deadline.UnixMilli()); len(got) != 0 {
		t.Fatalf("stopping application retained a viewing projection: %#v", got)
	}
	current.State = session.StateRunning
	delete(current.Resumable, peer.ID)
	if got := project(deadline); len(got.Connections) != 0 {
		t.Fatalf("disconnected watcher remained admitted: %#v", got.Connections)
	}
}

func TestPublisherKeepsControlAtSnapshotCutoffWhenIssueClockAdvances(t *testing.T) {
	const deadline = int64(1700000015000)
	controller := &session.Connection{ID: "pad", ExpiresAt: time.UnixMilli(deadline)}
	current := &session.RenderSession{State: session.StateRunning, ID: "app", Revision: 4, ControlEpoch: 3,
		ControllerConnectionID: controller.ID, Connections: map[string]*session.Connection{controller.ID: controller}}
	publisher := &Publisher{lastIssued: deadline}

	// A prior publication advanced the strictly ordered wire timestamp. The
	// older lease still had valid authority when this snapshot was sampled.
	first := publisher.envelope(deadline-1, []*session.RenderSession{current})
	if first.IssuedAt <= deadline || first.Sessions[0].ControllerID != controller.ID {
		t.Fatalf("wire timestamp cleared the sampled controller: %#v", first)
	}
	// A timely heartbeat renewed the original owner without changing its epoch.
	controller.ExpiresAt = time.UnixMilli(deadline + 15000)
	second := publisher.envelope(deadline+2, []*session.RenderSession{current})
	if second.IssuedAt <= first.IssuedAt || second.Sessions[0].ControllerID != first.Sessions[0].ControllerID ||
		second.Sessions[0].ControlEpoch != first.Sessions[0].ControlEpoch {
		t.Fatalf("renewal manufactured a control handover: %#v", second)
	}
}

func TestOverviewReadsLastAcknowledgementWhileGatewayIsUnresponsive(t *testing.T) {
	manager := session.NewManager(nil)
	if _, err := manager.Ensure(1, 2); err != nil {
		t.Fatal(err)
	}
	var hold atomic.Bool
	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	releaseGateway := func() { once.Do(func() { close(release) }) }
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hold.Load() {
			close(entered)
			<-release
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		var envelope Envelope
		if err := json.NewDecoder(r.Body).Decode(&envelope); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		writeAcknowledgement(t, w, envelope, "secret")
	}))
	defer server.Close()
	defer releaseGateway()
	publisher := New(manager, server.URL, "secret")
	publisher.client.Timeout = 5 * time.Second
	ctx := context.Background()
	if err := publisher.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	initial := publisher.Status()
	hold.Store(true)
	done := make(chan error, 1)
	go func() { done <- publisher.Sync(ctx) }()
	select {
	case <-entered:
	case err := <-done:
		t.Fatalf("publication ended before gateway stalled: %v", err)
	case <-time.After(2 * time.Second):
		t.Fatal("publication did not reach the gateway")
	}
	read := make(chan Overview, 1)
	go func() { read <- publisher.Overview() }()
	select {
	case overview := <-read:
		if len(overview.Sessions) != 1 || !overview.Media.Reachable || !overview.Media.LeaseValid ||
			overview.Media.AcknowledgedAt != initial.AcknowledgedAt {
			t.Fatalf("pending request changed the last acknowledgement: %+v", overview.Media)
		}
	case <-time.After(time.Second):
		t.Fatal("reading the last acknowledgement blocked on the gateway")
	}
	waiting, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	queued := make(chan error, 1)
	go func() { queued <- publisher.Sync(waiting) }()
	select {
	case err := <-queued:
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal("queued publication did not return the caller's deadline", err)
		}
	case <-time.After(time.Second):
		t.Fatal("queued publication kept waiting after the caller's deadline")
	}
	if status := publisher.Status(); !status.Reachable || status.AcknowledgedAt != initial.AcknowledgedAt {
		t.Fatalf("queued cancellation changed the last acknowledgement: %+v", status)
	}
	releaseGateway()
	if err := <-done; err == nil {
		t.Fatal("gateway failure unexpectedly succeeded")
	}
	if status := publisher.Status(); status.Reachable || status.AcknowledgedAt != initial.AcknowledgedAt {
		t.Fatalf("failed publication replaced the last acknowledgement: %+v", status)
	}
}

func TestPublisherRenewsCommittedLeaseWhileTransferWaitsForPersistence(t *testing.T) {
	st, err := store.New(filepath.Join(t.TempDir(), "orchestrator.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	manager, err := session.NewManagerWithStore(nil, st)
	if err != nil {
		t.Fatal(err)
	}
	initial, err := manager.Ensure(1, 2)
	if err != nil {
		t.Fatal(err)
	}
	first, err := manager.AddConnection(initial.ID, "first")
	if err != nil {
		t.Fatal(err)
	}
	second, err := manager.AddConnection(initial.ID, "second")
	if err != nil {
		t.Fatal(err)
	}
	if err := manager.Claim(initial.ID, first.ID); err != nil {
		t.Fatal(err)
	}
	committed, err := manager.Get(initial.ID)
	if err != nil {
		t.Fatal(err)
	}

	entered, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	releaseWrite := func() { releaseOnce.Do(func() { close(release) }) }
	defer releaseWrite()
	err = st.DB.Callback().Update().Before("gorm:update").Register("test:pause_session_write", func(tx *gorm.DB) {
		if tx.Statement.Table == "stream_sessions" {
			select {
			case <-entered:
			default:
				close(entered)
				<-release
			}
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	writeDone := make(chan error, 1)
	go func() {
		writeDone <- manager.Transfer(initial.ID, second.ID, first.ID, committed.ControlEpoch)
	}()
	select {
	case <-entered:
	case err := <-writeDone:
		t.Fatalf("session mutation ended before reaching the database: %v", err)
	case <-time.After(2 * time.Second):
		t.Fatal("session mutation did not reach the database")
	}

	received := make(chan Envelope, 3)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var envelope Envelope
		if err := json.NewDecoder(r.Body).Decode(&envelope); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		received <- envelope
		writeAcknowledgement(t, w, envelope, "secret")
	}))
	defer server.Close()
	publisher := New(manager, server.URL, "secret")
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for i := 0; i < 2; i++ {
		syncDone := make(chan error, 1)
		go func() { syncDone <- publisher.Sync(ctx) }()
		select {
		case err := <-syncDone:
			if err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal("media publication waited for the durable transfer")
		}
		got := <-received
		if got.ExpiresAt-got.IssuedAt != 10_000 || len(got.Sessions) != 1 {
			t.Fatalf("unexpected envelope while transfer is pending: %+v", got)
		}
		published := got.Sessions[0]
		if published.Revision != committed.Revision || published.ControlEpoch != committed.ControlEpoch || published.ControllerID != first.ID {
			t.Fatalf("a pending transfer changed published authority: %+v", published)
		}
		if len(published.Connections) != len(committed.Connections) {
			t.Fatalf("a media renewal changed membership: %+v", published.Connections)
		}
		for _, connection := range published.Connections {
			peer := committed.Connections[connection.ID]
			if peer == nil || connection.ExpiresAt != peer.ExpiresAt.UnixMilli() {
				t.Fatalf("a media renewal changed a connection deadline: %+v", connection)
			}
		}
	}
	releaseWrite()
	if err := <-writeDone; err != nil {
		t.Fatal(err)
	}
	if err := publisher.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	got := <-received
	if len(got.Sessions) != 1 || got.Sessions[0].Revision != committed.Revision+1 ||
		got.Sessions[0].ControlEpoch <= committed.ControlEpoch || got.Sessions[0].ControllerID != second.ID {
		t.Fatalf("the committed transfer was not published: %+v", got.Sessions)
	}
}

func TestOverviewPairsLiveSessionsWithoutInventingAppliedState(t *testing.T) {
	manager := session.NewManager(nil)
	s, err := manager.Ensure(1, 2)
	if err != nil {
		t.Fatal(err)
	}
	// The session has advanced while the signed publisher is still at revision 1.
	if err := manager.SetState(s.ID, session.StateRunning); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	p := &Publisher{manager: manager, status: Status{
		Reachable: true, AcknowledgedAt: now, LeaseExpiresAt: now + 10000,
		Revisions:    map[string]uint64{s.ID: s.Revision},
		Observations: map[string]SessionObservation{s.ID: {SessionID: s.ID, Revision: s.Revision, UpstreamActive: true}},
	}}
	got := p.Overview()
	if len(got.Sessions) != 1 || got.Sessions[0].Revision != s.Revision+1 || got.Media.Revisions[s.ID] != s.Revision ||
		got.Media.Observations[s.ID].Revision != s.Revision || !got.Media.ObservationsValid || got.SampledAt < now {
		t.Fatalf("overview hid pending reconciliation: %#v", got)
	}
	got.Sessions[0].Revision = 900
	got.Media.Revisions[s.ID] = 900
	delete(got.Media.Observations, s.ID)
	again := p.Overview()
	if again.Sessions[0].Revision != s.Revision+1 || again.Media.Revisions[s.ID] != s.Revision || len(again.Media.Observations) != 1 {
		t.Fatal("overview returned mutable manager or publisher state")
	}
	p.status.AcknowledgedAt -= observationFreshnessMS
	if p.Overview().Media.ObservationsValid {
		t.Fatal("overview extended observation freshness")
	}
}

func TestPublisherReconcilesCommittedChangesAndStops(t *testing.T) {
	manager := session.NewManager(nil)
	received := make(chan Envelope, 32)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mac := hmac.New(sha256.New, []byte("secret"))
		mac.Write([]byte(SigningContext))
		mac.Write(body)
		signature, _ := hex.DecodeString(r.Header.Get("X-Stream-State-Signature"))
		if r.Method != http.MethodPost || r.URL.Path != "/internal/v3/media-state" || !hmac.Equal(signature, mac.Sum(nil)) {
			t.Error("invalid signed request")
			w.WriteHeader(401)
			return
		}
		var envelope Envelope
		if err := json.Unmarshal(body, &envelope); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		received <- envelope
		writeAcknowledgement(t, w, envelope, "secret")
	}))
	defer server.Close()
	p := New(manager, server.URL, "secret")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() { p.Run(ctx, zap.NewNop()); close(done) }()
	await := func(predicate func(Envelope) bool) Envelope {
		t.Helper()
		timeout := time.NewTimer(2 * time.Second)
		defer timeout.Stop()
		for {
			select {
			case e := <-received:
				if predicate(e) {
					return e
				}
			case <-timeout.C:
				t.Fatal("state did not converge")
				return Envelope{}
			}
		}
	}
	first := await(func(e Envelope) bool { return len(e.Sessions) == 0 })
	s, err := manager.Ensure(2636897928, 609885969)
	if err != nil {
		t.Fatal(err)
	}
	c, err := manager.AddConnection(s.ID, "user")
	if err != nil {
		t.Fatal(err)
	}
	if err = manager.Claim(s.ID, c.ID); err != nil {
		t.Fatal(err)
	}
	claimed := await(func(e Envelope) bool { return len(e.Sessions) == 1 && e.Sessions[0].ControllerID == c.ID })
	if claimed.IssuedAt <= first.IssuedAt || claimed.ExpiresAt-claimed.IssuedAt != 10000 || claimed.Sessions[0].Revision != 3 {
		t.Fatal("invalid lease or revision")
	}
	time.Sleep(2 * time.Millisecond) // Connection deadlines on the wire use millisecond precision.
	if err = manager.Heartbeat(s.ID, c.ID, false, false); err != nil {
		t.Fatal(err)
	}
	renewed := await(func(e Envelope) bool {
		return len(e.Sessions) == 1 && len(e.Sessions[0].Connections) == 1 &&
			e.Sessions[0].Connections[0].ExpiresAt > claimed.Sessions[0].Connections[0].ExpiresAt
	})
	if renewed.IssuedAt <= claimed.IssuedAt || renewed.Sessions[0].Revision != claimed.Sessions[0].Revision ||
		renewed.Sessions[0].ControlEpoch != claimed.Sessions[0].ControlEpoch || renewed.Sessions[0].ControllerID != c.ID {
		t.Fatal("ordinary renewal changed the existing authority")
	}
	if err = manager.Disconnect(s.ID, c.ID); err != nil {
		t.Fatal(err)
	}
	await(func(e Envelope) bool {
		return len(e.Sessions) == 1 && e.Sessions[0].Revision == 4 && e.Sessions[0].ControllerID == "" && len(e.Sessions[0].Connections) == 0
	})
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("publisher did not stop")
	}
}

func TestPublisherDoesNotFollowRedirectOrAcceptFailure(t *testing.T) {
	leaked := false
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { leaked = true; w.WriteHeader(204) }))
	defer target.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer server.Close()
	p := New(session.NewManager(nil), server.URL, "secret")
	if err := p.Sync(context.Background()); err == nil {
		t.Fatal("redirect accepted")
	}
	if leaked {
		t.Fatal("signed state leaked to redirect target")
	}
	if p.Status().Reachable || p.Status().LeaseValid {
		t.Fatal("failed sync reported applied")
	}
}

func TestFailedSyncPreservesOnlyPreviousAcknowledgement(t *testing.T) {
	statusCode := http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if statusCode != http.StatusOK {
			w.WriteHeader(statusCode)
			return
		}
		var envelope Envelope
		if err := json.NewDecoder(r.Body).Decode(&envelope); err != nil {
			t.Error(err)
			return
		}
		writeAcknowledgement(t, w, envelope, "secret")
	}))
	defer server.Close()
	m := session.NewManager(nil)
	s, _ := m.Ensure(1, 2)
	p := New(m, server.URL, "secret")
	if err := p.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := p.Status(); !got.Reachable || !got.LeaseValid || got.Revisions[s.ID] != 1 {
		t.Fatal("missing acknowledgement")
	}
	_, _ = m.AddConnection(s.ID, "client")
	statusCode = http.StatusServiceUnavailable
	if err := p.Sync(context.Background()); err == nil {
		t.Fatal("gateway failure accepted")
	}
	got := p.Status()
	if got.Reachable || got.Revisions[s.ID] != 1 {
		t.Fatal("unacknowledged revision reported applied")
	}
	got.Revisions[s.ID] = 999
	if p.Status().Revisions[s.ID] != 1 {
		t.Fatal("status exposed mutable publisher state")
	}
	if got.ObservationsValid {
		t.Fatal("failed sync reported fresh observations")
	}
}

func writeAcknowledgement(t *testing.T, w http.ResponseWriter, request Envelope, secret string) {
	t.Helper()
	ack := Acknowledgement{SchemaVersion: 2, StateIssuedAt: request.IssuedAt, ObservedAt: time.Now().UnixMilli(), Sessions: []SessionObservation{}}
	for _, session := range request.Sessions {
		ack.Sessions = append(ack.Sessions, SessionObservation{SessionID: session.ID, Revision: session.Revision, MicrophoneTarget: TargetObservation{Epoch: session.Audio.Target.Epoch, State: "idle"}})
	}
	body, err := json.Marshal(ack)
	if err != nil {
		t.Fatal(err)
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(ObservationSigningContext))
	mac.Write(body)
	w.Header().Set("X-Stream-Observation-Signature", hex.EncodeToString(mac.Sum(nil)))
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(body)
}

package component

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stream-kit/orchestrator/internal/config"
	"go.uber.org/zap"
)

// Only this child executable exits; no deployed service is involved.
func TestComponentCrashChild(t *testing.T) {
	if path := os.Getenv("STREAM_KIT_COMPONENT_EXIT_FILE"); path != "" {
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			if _, err := os.Stat(path); err == nil {
				os.Exit(0)
			}
			time.Sleep(10 * time.Millisecond)
		}
		os.Exit(6)
	}
	if os.Getenv("STREAM_KIT_CRASH_CHILD") == "wait" {
		time.Sleep(30 * time.Second)
		os.Exit(0)
	}
	if os.Getenv("STREAM_KIT_CRASH_CHILD") == "1" {
		os.Exit(7)
	}
}

func TestConcurrentStartAndHealthErrorRetainSingleProcess(t *testing.T) {
	m := crashManager(t, 0)
	cfg := m.configs["test"]
	cfg.Env["STREAM_KIT_CRASH_CHILD"] = "wait"
	m.configs["test"] = cfg
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := m.Start("test"); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	cs := m.components["test"]
	cs.mu.Lock()
	proc, generation := cs.process, cs.generation
	cs.Status = StatusError // health timeout must not permit a duplicate process
	cs.mu.Unlock()
	if err := m.Start("test"); err != nil {
		t.Fatal(err)
	}
	cs.mu.Lock()
	same := cs.process == proc && proc != nil && cs.generation == generation && generation == 1
	cs.mu.Unlock()
	if !same {
		t.Fatal("start duplicated a live process")
	}
}

func crashManager(t *testing.T, attempts int) *Manager {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	m := NewManager(map[string]config.ComponentConfig{"test": {
		ExePath: exe, Args: "-test.run=^TestComponentCrashChild$",
		Env:            map[string]string{"STREAM_KIT_CRASH_CHILD": "1"},
		RestartOnCrash: true, MaxRestartAttempts: attempts, RestartDelay: 1,
	}}, 1, t.TempDir(), nil, zap.NewNop())
	t.Cleanup(m.Shutdown)
	return m
}

func awaitState(t *testing.T, m *Manager, status Status) *ComponentInfo {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		info, err := m.Get("test")
		if err != nil {
			t.Fatal(err)
		}
		if info.Status == status {
			return info
		}
		time.Sleep(10 * time.Millisecond)
	}
	info, _ := m.Get("test")
	t.Fatalf("waiting for %s: %+v", status, info)
	return nil
}

func TestAutomaticRestartHonorsCrashBudget(t *testing.T) {
	m := crashManager(t, 2)
	if err := m.Start("test"); err != nil {
		t.Fatal(err)
	}
	info := awaitState(t, m, StatusError)
	if info.CrashCount != 3 || info.PID != 0 {
		t.Fatalf("unexpected final state: %+v", info)
	}
}

func TestStopInvalidatesPendingAutomaticRestart(t *testing.T) {
	m := crashManager(t, 5)
	if err := m.Start("test"); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, StatusCrashed)
	if err := m.Stop("test"); err != nil {
		t.Fatal(err)
	}
	time.Sleep(1300 * time.Millisecond)
	info, _ := m.Get("test")
	if info.Status != StatusStopped || info.CrashCount != 1 || info.PID != 0 {
		t.Fatalf("stopped component restarted: %+v", info)
	}
}

func TestComponentExitingDuringShutdownDrainDoesNotCountAsCrash(t *testing.T) {
	m := crashManager(t, 2)
	exitFile := filepath.Join(t.TempDir(), "exit")
	m.configs["test"].Env["STREAM_KIT_COMPONENT_EXIT_FILE"] = exitFile
	events := make(chan Status, 8)
	m.onEvent = func(_ string, status Status) { events <- status }
	if err := m.Start("test"); err != nil {
		t.Fatal(err)
	}

	// The child can exit after shutdown is requested and before StopAll runs.
	m.BeginShutdown()
	if err := m.Start("test"); err == nil {
		t.Fatal("accepted a new start while draining requests for shutdown")
	}
	if err := os.WriteFile(exitFile, nil, 0600); err != nil {
		t.Fatal(err)
	}
	deadline := time.After(3 * time.Second)
	for {
		select {
		case status := <-events:
			switch status {
			case StatusStopped:
				info, _ := m.Get("test")
				if info.PID != 0 || info.CrashCount != 0 {
					t.Fatalf("unexpected state after shutdown: %+v", info)
				}
				return
			case StatusCrashed, StatusError:
				t.Fatalf("shutdown published unexpected component status: %s", status)
			}
		case <-deadline:
			t.Fatal("component exit did not publish stopped status")
		}
	}
}

func TestPreviousHealthCallbackCannotChangeNewLifetime(t *testing.T) {
	m := NewManager(map[string]config.ComponentConfig{"test": {}}, 1, t.TempDir(), nil, zap.NewNop())
	t.Cleanup(m.Shutdown)
	if err := m.Start("test"); err != nil {
		t.Fatal(err)
	}
	cs := m.components["test"]
	cs.mu.Lock()
	previous := cs.healthChecker
	cs.mu.Unlock()
	if err := m.Restart("test"); err != nil {
		t.Fatal(err)
	}
	if m.healthTransition("test", cs, previous, StatusStarting, StatusRunning, "") {
		t.Fatal("old health callback changed new lifetime")
	}
	select {
	case <-previous.ctx.Done():
	default:
		t.Fatal("previous health checker not cancelled")
	}
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := m.Restart("test"); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if err := m.Stop("test"); err != nil {
		t.Fatal(err)
	}
	info, _ := m.Get("test")
	if info.Status != StatusStopped {
		t.Fatalf("unexpected state: %+v", info)
	}
}

func TestHealthCloseCancelsOutstandingRequest(t *testing.T) {
	entered := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-r.Context().Done()
	}))
	defer server.Close()
	hc := NewHealthChecker("test", config.HealthCheckConfig{URL: server.URL}, zap.NewNop())
	defer hc.Close()
	done := make(chan bool, 1)
	go func() { done <- hc.Check() }()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("request not started")
	}
	hc.Close()
	select {
	case ok := <-done:
		if ok {
			t.Fatal("cancelled request passed")
		}
	case <-time.After(time.Second):
		t.Fatal("health request did not cancel")
	}
}

func TestComponentBecomesReadyAfterStartupDeadline(t *testing.T) {
	var ready atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if !ready.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	events := make(chan Status, 8)
	components := map[string]config.ComponentConfig{"test": {HealthCheck: config.HealthCheckConfig{
		URL: server.URL, StartupTimeoutSeconds: 1, IntervalSeconds: 1, HealthyThreshold: 2,
	}}}
	m := NewManager(components, 1, t.TempDir(), func(_ string, status Status) { events <- status }, zap.NewNop())
	defer m.Shutdown()
	if err := m.Start("test"); err != nil {
		t.Fatal(err)
	}
	await := func(expected Status) {
		t.Helper()
		select {
		case status := <-events:
			if status != expected {
				t.Fatalf("got %s, want %s", status, expected)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("component health did not reach %s", expected)
		}
	}
	await(StatusStarting)
	await(StatusUnhealthy)
	ready.Store(true)
	await(StatusRunning)
	if info, _ := m.Get("test"); info.LastError != "" {
		t.Fatalf("startup error survived recovery: %q", info.LastError)
	}
}

func TestShutdownRejectsSubsequentStarts(t *testing.T) {
	m := NewManager(map[string]config.ComponentConfig{"test": {}}, 1, t.TempDir(), nil, zap.NewNop())
	if err := m.Start("test"); err != nil {
		t.Fatal(err)
	}
	m.Shutdown()
	if m.StartAllAsync() {
		t.Fatal("batch start accepted after shutdown")
	}
	if err := m.Start("test"); err == nil {
		t.Fatal("start accepted after shutdown")
	}
	if err := m.Restart("test"); err == nil {
		t.Fatal("restart accepted after shutdown")
	}
	info, _ := m.Get("test")
	if info.Status != StatusStopped {
		t.Fatalf("unexpected shutdown state: %+v", info)
	}
}

func TestForceStopWaitsForOwnedChild(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	proc, err := StartProcess(exe, "-test.run=^TestComponentCrashChild$", "",
		map[string]string{"STREAM_KIT_CRASH_CHILD": "wait"}, NewRingBuffer(10), zap.NewNop())
	if err != nil {
		t.Fatal(err)
	}
	go proc.RunWait()
	t.Cleanup(func() {
		if err := forceStop(proc); err != nil {
			t.Error(err)
		}
	})
	if err := forceStop(proc); err != nil {
		t.Fatal(err)
	}
	select {
	case <-proc.Done:
	default:
		t.Fatal("termination returned before process exit")
	}
}

func TestComponentPreflightChild(t *testing.T) {
	if marker := os.Getenv("STREAM_KIT_PREFLIGHT_WAIT_MARKER"); marker != "" {
		if err := os.WriteFile(marker, []byte("started"), 0600); err != nil {
			os.Exit(8)
		}
		time.Sleep(30 * time.Second)
		os.Exit(0)
	}
	if os.Getenv("STREAM_KIT_CRASH_CHILD") != "wait" {
		return
	}
	if data, err := os.ReadFile("preflight-ready"); err == nil && string(data) == "valid" {
		os.Exit(0)
	}
	os.Stderr.WriteString("private-preflight-diagnostic")
	os.Exit(9)
}

func TestShutdownCancelsNativePreflightBeforeLaunch(t *testing.T) {
	m := crashManager(t, 0)
	cfg := m.configs["test"]
	marker := filepath.Join(t.TempDir(), "preflight-started")
	cfg.Env["STREAM_KIT_PREFLIGHT_WAIT_MARKER"] = marker
	cfg.PreflightArgs = "-test.run=^TestComponentPreflightChild$"
	m.configs["test"] = cfg
	started := make(chan error, 1)
	go func() { started <- m.Start("test") }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(marker); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("native preflight did not start")
		}
		time.Sleep(10 * time.Millisecond)
	}
	stopped := make(chan struct{})
	go func() { m.Shutdown(); close(stopped) }()
	select {
	case <-stopped:
	case <-time.After(3 * time.Second):
		t.Fatal("shutdown waited for preflight timeout")
	}
	if err := <-started; err == nil {
		t.Fatal("cancelled preflight allowed launch")
	}
	cs := m.components["test"]
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.Status != StatusStopped || cs.process != nil || cs.PID != 0 || cs.generation != 1 {
		t.Fatalf("shutdown launched component: status=%s pid=%d generation=%d", cs.Status, cs.PID, cs.generation)
	}
}

func TestFailedPreflightPreservesRunningProcess(t *testing.T) {
	m := crashManager(t, 0)
	cfg := m.configs["test"]
	cfg.Env["STREAM_KIT_CRASH_CHILD"] = "wait"
	cfg.WorkingDir = t.TempDir()
	cfg.PreflightArgs = "-test.run=^TestComponentPreflightChild$"
	m.configs["test"] = cfg
	marker := filepath.Join(cfg.WorkingDir, "preflight-ready")
	if err := os.WriteFile(marker, []byte("valid"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := m.Start("test"); err != nil {
		t.Fatal(err)
	}
	cs := m.components["test"]
	cs.mu.Lock()
	proc, hc, generation := cs.process, cs.healthChecker, cs.generation
	cs.mu.Unlock()
	if err := os.Remove(marker); err != nil {
		t.Fatal(err)
	}
	err := m.Restart("test")
	if err == nil || strings.Contains(err.Error(), "private-preflight-diagnostic") {
		t.Fatalf("unexpected preflight error: %v", err)
	}
	cs.mu.Lock()
	unchanged := cs.process == proc && cs.healthChecker == hc && cs.generation == generation
	cs.mu.Unlock()
	if !unchanged {
		t.Fatal("failed preflight changed running ownership")
	}
	select {
	case <-proc.Done:
		t.Fatal("failed preflight stopped running process")
	default:
	}
	if err := m.Stop("test"); err != nil {
		t.Fatal(err)
	}
	if err := m.Start("test"); err == nil {
		t.Fatal("start accepted invalid native configuration")
	}
	info, _ := m.Get("test")
	if info.PID != 0 || info.Status != StatusError {
		t.Fatalf("invalid preflight launched process: %+v", info)
	}
}

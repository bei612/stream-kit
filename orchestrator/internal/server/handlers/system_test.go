package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stream-kit/orchestrator/internal/config"
	"github.com/stream-kit/orchestrator/internal/store"
	"go.uber.org/zap"
)

func TestSystemReadinessSeparatesProcessHealthFromUsability(t *testing.T) {
	database, err := store.New(filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	cfg := &config.Config{Components: map[string]config.ComponentConfig{}}
	handler := NewSystemHandler(cfg, database, nil, zap.NewNop())
	mux := gin.New()
	mux.GET("/health", handler.Health)
	mux.GET("/ready", handler.Readiness)

	check := func(path string, wantStatus int, wantReady bool) {
		t.Helper()
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		var body struct {
			Data struct {
				Ready *bool `json:"ready"`
			} `json:"data"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if response.Code != wantStatus || body.Data.Ready == nil || *body.Data.Ready != wantReady {
			t.Fatalf("%s: HTTP %d and %s, want HTTP %d and ready=%t", path, response.Code, response.Body, wantStatus, wantReady)
		}
	}

	check("/ready", http.StatusOK, true)
	cfg.Components["required"] = config.ComponentConfig{AutoStart: true, ExePath: "/required"}
	check("/health", http.StatusOK, false)
	check("/ready", http.StatusServiceUnavailable, false)
	delete(cfg.Components, "required")
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}
	check("/health", http.StatusOK, false)
	check("/ready", http.StatusServiceUnavailable, false)
}

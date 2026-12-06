package display

import (
	"errors"
	"testing"

	"github.com/stream-kit/orchestrator/internal/model"
)

func TestStartupDisplayChecksTheSelectedActiveOutput(t *testing.T) {
	outputs := parseOutputs(`Screen 0: minimum 8 x 8, current 5760 x 2160, maximum 32767 x 32767
HDMI-1 connected primary 1920x1080+0+0 (normal left)
   3840x2160     60.00
DP-1 connected 3840x2160+1920+0 (normal left)
HDMI-2 disconnected (normal left)
DP-2 connected (normal left)
`)
	tests := []struct {
		name        string
		requirement model.DisplayRequirement
		ready       bool
	}{
		{"1080p main output", model.DisplayRequirement{Output: "HDMI-1", Resolution: "1920x1080"}, true},
		{"4K second output", model.DisplayRequirement{Output: "DP-1", Resolution: "3840x2160"}, true},
		{"current mode is lower than requested", model.DisplayRequirement{Output: "HDMI-1", Resolution: "3840x2160"}, false},
		{"any current mode", model.DisplayRequirement{Output: "DP-1"}, true},
		{"disconnected", model.DisplayRequirement{Output: "HDMI-2"}, false},
		{"connected but disabled", model.DisplayRequirement{Output: "DP-2"}, false},
	}
	if len(outputs) != 4 {
		t.Fatalf("expected four possible outputs, got %+v", outputs)
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := checkOutput(tt.requirement, outputs)
			if tt.ready && err != nil || !tt.ready && !errors.Is(err, ErrUnavailable) {
				t.Fatalf("ready=%v, got %v", tt.ready, err)
			}
		})
	}
}

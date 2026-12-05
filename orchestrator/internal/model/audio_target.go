package model

import (
	"strings"
	"unicode"
)

// AudioEndpointSelection describes the desired route independently of a session's epoch.
type AudioEndpointSelection struct {
	NodeID          string `json:"node_id,omitempty"`
	Mode            string `json:"mode"`
	RenderDeviceID  string `json:"render_device_id"`
	CaptureDeviceID string `json:"capture_device_id"`
}

func (target AudioEndpointSelection) Valid() bool {
	if target.Mode == "remote" {
		if target.NodeID == "" || target.NodeID == "primary" || len(target.NodeID) > 128 {
			return false
		}
		for _, c := range target.NodeID {
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
				return false
			}
		}
	} else if target.NodeID != "" {
		return false
	}
	switch target.Mode {
	case "disabled", "upstream":
		return target.RenderDeviceID == "" && target.CaptureDeviceID == ""
	case "local", "remote":
		return validDeviceID(target.RenderDeviceID) && validDeviceID(target.CaptureDeviceID) && target.RenderDeviceID != target.CaptureDeviceID
	default:
		return false
	}
}

func validDeviceID(id string) bool {
	return id != "" && len(id) <= 4096 && strings.TrimSpace(id) == id && !strings.ContainsFunc(id, unicode.IsControl)
}

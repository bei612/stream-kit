package model

import "testing"

func TestDisplayRequirementValidation(t *testing.T) {
	for _, req := range []DisplayRequirement{
		{}, {Output: "DP-1-0"}, {Output: "HDMI-2", Resolution: "3840x2160"},
	} {
		if err := req.Validate(); err != nil {
			t.Errorf("%+v was rejected: %v", req, err)
		}
	}
	for _, req := range []DisplayRequirement{
		{Resolution: "3840x2160"}, {Output: "--current"}, {Output: "HDMI-1", Resolution: "3840×2160"},
		{Output: "HDMI-1", Resolution: "9999x2160"}, {Output: "HDMI-1", Resolution: "1920x10"},
	} {
		if err := req.Validate(); err == nil {
			t.Errorf("%+v was accepted", req)
		}
	}
}

package model

import (
	"errors"
	"regexp"
	"strconv"
)

// DisplayRequirement is checked when a new application instance starts.
// The empty value disables the check. Resolution is optional.
type DisplayRequirement struct {
	Output     string `json:"output"`
	Resolution string `json:"resolution,omitempty"`
}

var displayOutputName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`)
var displayResolution = regexp.MustCompile(`^([1-9][0-9]{1,3})x([1-9][0-9]{1,3})$`)

func (r DisplayRequirement) Enabled() bool { return r.Output != "" }

func (r DisplayRequirement) Validate() error {
	if !r.Enabled() && r.Resolution == "" {
		return nil
	}
	if !displayOutputName.MatchString(r.Output) {
		return errors.New("请选择有效的显示输出")
	}
	if r.Resolution == "" {
		return nil
	}
	mode := displayResolution.FindStringSubmatch(r.Resolution)
	if mode == nil {
		return errors.New("分辨率格式应为宽x高，例如 3840x2160")
	}
	width, _ := strconv.Atoi(mode[1])
	height, _ := strconv.Atoi(mode[2])
	if width < 16 || height < 16 || width > 8192 || height > 8192 {
		return errors.New("分辨率宽和高均须在 16 至 8192 像素之间")
	}
	return nil
}

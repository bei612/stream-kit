// Package display checks the current output of the render user's X11 session.
package display

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/stream-kit/orchestrator/internal/model"
)

type Output struct {
	Name       string `json:"name"`
	Connected  bool   `json:"connected"`
	Resolution string `json:"resolution,omitempty"`
}

var (
	ErrUnavailable = errors.New("应用所需的显示输出尚未就绪")
	activeMode     = regexp.MustCompile(`^([0-9]+x[0-9]+)[+-][0-9]+[+-][0-9]+$`)
)

// List reads the renderer's X11 session without changing its output or mode.
func List(ctx context.Context, environment map[string]string) ([]Output, error) {
	if runtime.GOOS != "linux" {
		return nil, fmt.Errorf("%w：当前平台不支持 X11 输出检查", ErrUnavailable)
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/xrandr", "--current")
	cmd.Env = os.Environ()
	for _, key := range []string{"DISPLAY", "XAUTHORITY"} {
		if value, ok := environment[key]; ok {
			cmd.Env = append(cmd.Env, key+"="+value)
		}
	}
	cmd.Env = append(cmd.Env, "LC_ALL=C")
	result, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%w：无法读取渲染桌面的 X11 输出", ErrUnavailable)
	}
	return parseOutputs(string(result)), nil
}

func parseOutputs(result string) []Output {
	outputs := []Output{}
	for _, line := range strings.Split(result, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 || (model.DisplayRequirement{Output: fields[0]}).Validate() != nil {
			continue
		}
		if fields[1] != "connected" && fields[1] != "disconnected" && fields[1] != "unknown" {
			continue
		}
		output := Output{Name: fields[0], Connected: fields[1] == "connected"}
		if output.Connected && len(fields) > 2 {
			mode := fields[2:]
			if mode[0] == "primary" {
				mode = mode[1:]
			}
			if len(mode) > 0 {
				if active := activeMode.FindStringSubmatch(mode[0]); active != nil {
					output.Resolution = active[1]
				}
			}
		}
		outputs = append(outputs, output)
	}
	return outputs
}

func Check(ctx context.Context, requirement model.DisplayRequirement, environment map[string]string) error {
	if err := requirement.Validate(); err != nil {
		return err
	}
	if !requirement.Enabled() {
		return nil
	}
	outputs, err := List(ctx, environment)
	if err != nil {
		return err
	}
	return checkOutput(requirement, outputs)
}

func checkOutput(requirement model.DisplayRequirement, outputs []Output) error {
	for _, output := range outputs {
		if output.Name != requirement.Output || output.Resolution == "" {
			continue
		}
		if requirement.Resolution == "" || output.Resolution == requirement.Resolution {
			return nil
		}
		return fmt.Errorf("%w：%s 当前为 %s，需要 %s", ErrUnavailable, output.Name, output.Resolution, requirement.Resolution)
	}
	return fmt.Errorf("%w：请连接并启用 %s", ErrUnavailable, requirement.Output)
}

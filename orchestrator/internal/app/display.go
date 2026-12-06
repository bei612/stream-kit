package app

import (
	"context"
	"fmt"
	"net"
	"os"
	"runtime"
	"slices"
	"strings"

	"github.com/stream-kit/orchestrator/internal/display"
	"github.com/stream-kit/orchestrator/internal/model"
	"github.com/stream-kit/orchestrator/internal/sunshine"
)

type DisplayInventory struct {
	Supported bool             `json:"supported"`
	Available bool             `json:"available"`
	Outputs   []display.Output `json:"outputs"`
}

func (m *Manager) displayChecksSupported() bool {
	if runtime.GOOS != "linux" || m.sunClient == nil || m.config.Components["sunshine"].ExePath == "" {
		return false
	}
	host, _, err := m.sunClient.RendererEndpoint()
	host = strings.Trim(host, "[]")
	return err == nil && (strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback())
}

func (m *Manager) DisplayOutputs(ctx context.Context) DisplayInventory {
	inventory := DisplayInventory{Supported: m.displayChecksSupported(), Outputs: []display.Output{}}
	if inventory.Supported {
		if outputs, err := display.List(ctx, m.config.Components["sunshine"].Env); err == nil {
			inventory.Available = true
			inventory.Outputs = outputs
		}
	}
	return inventory
}

func (m *Manager) displayPreparation(requirement *model.DisplayRequirement) ([]sunshine.AppPreparation, error) {
	if requirement == nil || (!requirement.Enabled() && requirement.Resolution == "") {
		return nil, nil
	}
	if err := requirement.Validate(); err != nil {
		return nil, err
	}
	if !m.displayChecksSupported() {
		return nil, fmt.Errorf("显示启动条件需要本机托管的 Linux X11 编码器")
	}
	program, err := os.Executable()
	if err != nil {
		return nil, fmt.Errorf("无法确认 Stream Kit 程序入口: %w", err)
	}
	command := quoteProgram(program) + " check-display --output " + quoteProgram(requirement.Output)
	if requirement.Resolution != "" {
		command += " --resolution " + quoteProgram(requirement.Resolution)
	}
	return []sunshine.AppPreparation{{Do: command}}, nil
}

func (m *Manager) confirmDisplayPreparation(app *model.App, registered sunshine.ManagedApp) error {
	expected, err := m.displayPreparation(app.DisplayRequirement)
	if err != nil {
		return err
	}
	if !slices.Equal(expected, registered.App.Preparation) {
		return fmt.Errorf("编码器的应用启动条件与保存值不一致，请重新同步应用配置")
	}
	return nil
}

func (m *Manager) requireDisplayForLaunch(ctx context.Context, app *model.App, active sunshine.Runtime) error {
	if app.DisplayRequirement == nil ||
		(active.AppID == app.ID && active.GameStreamID == app.SunshineAppID && active.InstanceID != "") {
		return nil
	}
	if !m.displayChecksSupported() {
		return fmt.Errorf("%w：该应用需要本机托管的 Linux X11 编码器", display.ErrUnavailable)
	}
	return display.Check(ctx, *app.DisplayRequirement, m.config.Components["sunshine"].Env)
}

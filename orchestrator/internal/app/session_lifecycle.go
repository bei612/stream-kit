package app

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/stream-kit/orchestrator/internal/model"
	"github.com/stream-kit/orchestrator/internal/moonlight"
	"github.com/stream-kit/orchestrator/internal/session"
	"go.uber.org/zap"
)

func (m *Manager) resolveRendererStream(ctx context.Context, appID uint32, enroll bool) (*moonlight.StreamURLInfo, error) {
	if m.sunClient == nil || m.moonClient == nil {
		return nil, fmt.Errorf("渲染组件未配置")
	}
	address, port, err := m.sunClient.RendererEndpoint()
	if err != nil {
		return nil, err
	}
	if enroll {
		return m.moonClient.FindManagedStream(ctx, address, port, appID, m.sunClient.ApprovePairing)
	}
	return m.moonClient.FindRendererStream(ctx, address, port, appID)
}

// ConfigureSessionLifecycle wires the existing session authority and signed
// media publisher before serving requests. It must not be changed at runtime.
func (m *Manager) ConfigureSessionLifecycle(sessions *session.Manager, syncMedia func(context.Context) error) {
	m.sessions, m.syncMedia = sessions, syncMedia
}

// EnsureViewingSession shares the application lifecycle boundary with stop and
// delete. Admission checks authoritative registration while holding that boundary;
// a stale browser URL cannot recreate a session after its app was removed.
func (m *Manager) EnsureViewingSession(ctx context.Context, hostID, appID int64, invitationUntil time.Time) (*session.RenderSession, error) {
	m.runtimeMu.Lock()
	defer m.runtimeMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if hostID <= 0 || appID <= 0 || hostID > math.MaxUint32 || appID > math.MaxUint32 {
		return nil, session.ErrInvalidState
	}
	if m.sessions == nil || m.moonClient == nil || m.sunClient == nil {
		return nil, session.ErrInvalidState
	}
	target, err := m.appForGameStreamID(appID)
	if err != nil {
		return nil, err
	}
	switch target.Status {
	case model.AppStatusReady, model.AppStatusStopped, model.AppStatusCrashed, model.AppStatusRunning:
	default:
		return nil, session.ErrInvalidState
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	registered, err := m.sunClient.GetManagedApp(ctx, target.ID)
	if err != nil {
		return nil, err
	}
	if int64(registered.GameStreamID) != appID {
		return nil, session.ErrInvalidState
	}
	if err := m.confirmDisplayPreparation(target, registered); err != nil {
		return nil, err
	}
	if target.DisplayRequirement != nil {
		running, err := m.sunClient.Runtime(ctx)
		if err != nil {
			return nil, err
		}
		if err := m.requireDisplayForLaunch(ctx, target, running); err != nil {
			return nil, err
		}
	}
	stream, err := m.resolveRendererStream(ctx, uint32(appID), false)
	if err != nil {
		return nil, err
	}
	if int64(stream.HostID) != hostID {
		return nil, session.ErrInvalidState
	}
	// A shutdown can persist revocation before the encoder/gateway acknowledge
	// it. Finish that transaction after both services return, before issuing a
	// new generation. Never reopen the old generation or bypass native ownership.
	if err := m.completePendingStop(target); err != nil {
		return nil, err
	}
	return m.sessions.EnsureAdmissionWithAudioTarget(hostID, appID, invitationUntil, target.DefaultAudioTarget)
}

func (m *Manager) appForGameStreamID(appID int64) (*model.App, error) {
	apps, err := m.store.ListApps()
	if err != nil {
		return nil, fmt.Errorf("%w: %v", session.ErrPersistence, err)
	}
	var app *model.App
	for i := range apps {
		if int64(apps[i].SunshineAppID) == appID {
			if app != nil {
				return nil, session.ErrInvalidState
			}
			app = &apps[i]
		}
	}
	if app == nil {
		return nil, session.ErrNotFound
	}
	return app, nil
}

// StopFromController returns accepted once the generation is durably fenced.
// After that point, cleanup survives a disconnected HTTP client.
func (m *Manager) StopFromController(ctx context.Context, id, connectionID string, expectedEpoch uint64) (accepted bool, err error) {
	m.runtimeMu.Lock()
	defer m.runtimeMu.Unlock()
	if m.sessions == nil || m.syncMedia == nil {
		return false, session.ErrInvalidState
	}
	current, err := m.sessions.Get(id)
	if err != nil {
		return false, err
	}
	if current.ControlEpoch != expectedEpoch || !current.CanStopFromConnection(connectionID, time.Now()) {
		return false, session.ErrControllerChanged
	}
	app, err := m.appForGameStreamID(current.AppID)
	if err != nil {
		return false, err
	}
	unlock, err := m.TryLock(app.ID)
	if err != nil {
		return false, err
	}
	defer unlock()
	resolve, cancel := context.WithTimeout(ctx, 10*time.Second)
	target, err := m.resolveRendererStream(resolve, uint32(current.AppID), false)
	cancel()
	if err != nil {
		return false, err
	}
	if int64(target.HostID) != current.HostID || int64(target.AppID) != current.AppID {
		return false, session.ErrInvalidState
	}
	if err := ctx.Err(); err != nil {
		return false, err
	}
	instance, err := m.sessions.BeginControllerStop(id, connectionID, expectedEpoch)
	if err != nil {
		return false, err
	}
	sync, cancelSync := context.WithTimeout(context.Background(), 10*time.Second)
	err = m.syncMedia(sync)
	cancelSync()
	if err != nil {
		m.logger.Warn("控制端停止已提交，媒体撤权待确认", zap.Error(err))
		return true, err
	}
	if err := m.finishManagedStop(app, id, instance); err != nil {
		m.logger.Warn("控制端停止已提交，应用停止待确认", zap.Error(err))
		return true, err
	}
	m.store.CreateLog("app", app.ID, "stop", "success", "控制端已停止应用串流", nil)
	return true, nil
}

// completePendingStop requires runtimeMu. Finish an already requested stop at
// either admission or settings boundaries using the same acknowledged lifecycle.
// Active/starting sessions remain protected; this never initiates their stop.
func (m *Manager) completePendingStop(app *model.App) error {
	if m.sessions == nil || app.SunshineAppID <= 0 {
		return nil
	}
	for _, previous := range m.sessions.List() {
		if previous.AppID == int64(app.SunshineAppID) && previous.State == session.StateStopping {
			if previous.ObservedStop {
				if m.syncMedia == nil {
					return session.ErrInvalidState
				}
				ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
				err := m.syncMedia(ctx)
				cancel()
				if err != nil {
					return err
				}
				return m.sessions.CompleteStop(previous.ID)
			}
			if err := m.stopManagedExecution(app); err != nil {
				return fmt.Errorf("恢复未完成的停止操作失败: %w", err)
			}
			break
		}
	}
	return nil
}

// stopManagedExecution orders admission revocation, gateway acknowledgement,
// native execution stop and session completion. No failure restores old viewers
// or reports a completed stop; the persisted stopping state can be retried.
func (m *Manager) stopManagedExecution(app *model.App) error {
	id, err := m.revokeViewingSession(app)
	if err != nil {
		return err
	}
	var instance string
	if id != "" {
		current, err := m.sessions.Get(id)
		if err != nil {
			return err
		}
		instance = current.NativeInstanceID
	}
	return m.finishManagedStop(app, id, instance)
}

func (m *Manager) finishManagedStop(app *model.App, id, instance string) error {
	if err := m.stopExecution(app, instance); err != nil {
		return err
	}
	if id != "" {
		if err := m.sessions.CompleteStop(id); err != nil {
			return fmt.Errorf("程序已停止，会话结束状态尚未提交，请重试: %w", err)
		}
	}
	return nil
}

// reconcileObservedSession requires runtimeMu and a successful native Runtime
// response. Missing/unreachable services never authorize a terminal transition.
// Native execution was already observed; this path only withdraws old viewing
// authority, and deliberately does not call stopExecution on a possible new run.
func (m *Manager) reconcileObservedSession(app *model.App, nativeInstance string) error {
	if m.sessions == nil || m.syncMedia == nil || m.moonClient == nil || app.SunshineAppID <= 0 {
		return nil
	}
	needed := false
	for _, s := range m.sessions.List() {
		if s.AppID == int64(app.SunshineAppID) && s.State != session.StateStopped {
			needed = true
			break
		}
	}
	if !needed {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	target, err := m.resolveRendererStream(ctx, uint32(app.SunshineAppID), false)
	if err != nil {
		return err
	}
	id, err := m.sessions.ObserveNativeRuntime(int64(target.HostID), int64(target.AppID), nativeInstance, time.Now())
	if err != nil {
		return err
	}
	if id == "" {
		return m.completePendingStop(app)
	}
	if err := m.syncMedia(ctx); err != nil {
		return err
	}
	return m.sessions.CompleteStop(id)
}

func (m *Manager) revokeViewingSession(app *model.App) (string, error) {
	if m.sessions == nil || app.SunshineAppID <= 0 {
		return "", nil
	}
	// Admission uses the same runtimeMu boundary as stop/delete, so no new
	// generation can appear between this inspection and the native acknowledgement.
	needed := false
	for _, s := range m.sessions.List() {
		if s.AppID == int64(app.SunshineAppID) && s.State != session.StateStopped {
			needed = true
			break
		}
	}
	if !needed {
		return "", nil
	}
	if m.moonClient == nil || m.syncMedia == nil {
		return "", fmt.Errorf("媒体网关未配置，无法确认观看会话已撤销")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	// Host identity is authoritative gateway metadata, never an app name or a
	// cached URL. Ambiguous/missing catalogs cannot authorize another host's stop.
	target, err := m.resolveRendererStream(ctx, uint32(app.SunshineAppID), false)
	if err != nil {
		return "", fmt.Errorf("无法确认观看会话所属主机: %w", err)
	}
	id, err := m.sessions.BeginStop(int64(target.HostID), int64(target.AppID))
	if err != nil {
		return "", fmt.Errorf("观看会话停止状态提交失败: %w", err)
	}
	if id == "" {
		return "", fmt.Errorf("观看会话与网关主机归属不一致，停止尚未执行")
	}
	if err := m.syncMedia(ctx); err != nil {
		return "", fmt.Errorf("观看会话已禁止接入，媒体网关撤销尚未确认，请重试: %w", err)
	}
	return id, nil
}

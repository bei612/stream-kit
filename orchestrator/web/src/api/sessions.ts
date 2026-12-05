export interface SessionAudio {
  target: AudioTarget
  program_gain_db: number
  microphone_gain_db: number
  microphone_enabled: boolean
  broadcast_controller_microphone: boolean
  controller_monitor: boolean
}

export interface AudioEndpointSelection {
  mode: 'disabled' | 'upstream' | 'local' | 'remote'
  node_id?: string
  render_device_id: string
  capture_device_id: string
}

export interface AudioTarget extends AudioEndpointSelection {
  epoch: number
}

export function sameAudioEndpointSelection(a: AudioEndpointSelection, b: AudioEndpointSelection) {
  return a.mode === b.mode && a.node_id === b.node_id && a.render_device_id === b.render_device_id && a.capture_device_id === b.capture_device_id
}

export function hasCompleteAudioEndpointSelection(target: AudioEndpointSelection) {
  if (target.mode === 'upstream' || target.mode === 'disabled') return true
  return (target.mode === 'local' || !!target.node_id) && !!target.render_device_id && !!target.capture_device_id && target.render_device_id !== target.capture_device_id
}

export interface SessionPolicy {
  controller_disconnect_policy: 'release'
  max_viewers: number
  allow_viewer_microphone: boolean
}

export interface SessionConnection {
  device_id?: string
  exhibition?: boolean
  connection_id: string
  user_id?: string
  client_type?: 'unknown' | 'web' | 'android'
  role: 'viewer' | 'controller'
  state: string
  microphone: boolean
  microphone_live: boolean
  connected_at: string
  last_heartbeat_at: string
  expires_at: string
}

export interface RenderSession {
  control_epoch: number
  session_id: string
  revision: number
  host_id: number
  app_id: number
  state: 'starting' | 'running' | 'degraded' | 'stopping' | 'stopped'
  admission_until?: string
  controller_connection_id?: string
  connections: Record<string, SessionConnection>
  audio: SessionAudio
  policy: SessionPolicy
  created_at: string
  updated_at: string
}

export interface MediaControlStatus {
  reachable: boolean
  lease_valid: boolean
  acknowledged_at_ms: number
  lease_expires_at_ms: number
  applied_revisions: Record<string, number>
  observed_at_ms: number
  observations_valid: boolean
  observations_expires_at_ms: number
  observations: Record<string, MediaObservation>
}

export interface ExhibitionStartup {
  auto_microphone: boolean
  mute_playback: boolean
}

export interface ExhibitionConfiguration {
  device_id: string
  revision: number
  name: string
  startup: ExhibitionStartup
}

export interface StreamSessionOverview {
  exhibition_device?: string
  exhibition_settings?: ExhibitionConfiguration
  sampled_at_ms: number
  sessions: RenderSession[]
  media: MediaControlStatus
}

export interface TimedStreamSessionOverview extends StreamSessionOverview {
  request_started_at_ms: number
  request_started_monotonic_ms: number
}

// Server leases use the server clock. Conservatively charge the whole request
// duration against freshness, then age the snapshot even while polling fails.
// A backwards wall-clock change cannot extend freshness; a forwards jump fails
// closed. Monotonic time also covers ordinary local clock adjustments.
export function overviewServerTime(snapshot: TimedStreamSessionOverview, wallNow = Date.now(), monotonicNow = performance.now()): number {
  return snapshot.sampled_at_ms + Math.max(0, wallNow - snapshot.request_started_at_ms, monotonicNow - snapshot.request_started_monotonic_ms)
}

export interface TargetDeviceStatus {
  device_open: boolean
  device_sample_frames: number
  dropped_frames: number
  xruns: number
  realtime_denied: boolean
  error: string | null
}

export interface MediaObservation {
  session_id: string
  revision: number
  upstream_active: boolean
  subscribers: number
  microphone_target: {
    epoch: number
    state: 'unconfigured' | 'idle' | 'pending' | 'disabled' | 'device_open' | 'device_failed' | 'upstream_transport' | 'remote_transport'
    device: TargetDeviceStatus | null
    error: string | null
  }
}

// A saved policy, an acknowledged revision and an observed device are separate
// facts. Never render stale runtime telemetry as evidence of current delivery.
export function currentMediaObservation(status: MediaControlStatus | null | undefined, session: Pick<RenderSession, 'session_id' | 'revision'>, now = Date.now()): MediaObservation | undefined {
  if (!status?.reachable || !status.lease_valid || !status.observations_valid ||
    now >= status.lease_expires_at_ms || now < status.acknowledged_at_ms || !(now < status.observations_expires_at_ms)) return undefined
  const observed = status.observations?.[session.session_id]
  return observed?.session_id === session.session_id && observed.revision === session.revision ? observed : undefined
}

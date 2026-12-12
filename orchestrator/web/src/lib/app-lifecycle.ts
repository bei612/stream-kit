import type { ApplicationView } from '../api/management'

// Session preparation can precede the first renderer status event by seconds.
// Keep command grants on the server and derive both UI labels from the same view.
export function appLifecycle(app: Pick<ApplicationView, 'status' | 'lifecycle'>) {
  const session = app.lifecycle?.session_state
  const stream = session === 'starting' || session === 'running' || session === 'stopping' || session === 'degraded'
    ? session
    : undefined
  return {
    stream,
    launchLabel: stream || app.status === 'running' ? 'apps.enterStream' : 'apps.startStream',
  } as const
}

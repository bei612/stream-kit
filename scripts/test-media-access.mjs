// Retired historical VM/fake-fetch fixture; retained for provenance only.
// Its implicit resume/ticket assumptions are not the current protocol contract.
// Current conformance requires real SQLite handlers plus version-matched native
// and installed playwright-cli flows; this fixture is not an acceptance gate.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from '../orchestrator/web/node_modules/typescript/lib/typescript.js'

const source = readFileSync(new URL('../third_party/moonlight-web-stream/web/stream/media_access.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText

function browser(replies, config = { managed_streaming: true, control_plane_url: 'https://control.example' }, clock = performance) {
  const calls = []
  const window = {
    location: new URL('https://gateway.example/stream.html?hostId=1&appId=2&mediaControlToken=old-admin&mediaControlUrl=https://attacker.example#join=short-invitation'),
    setTimeout, clearTimeout,
    history: { replaceState(_state, _title, url) { window.location = new URL(url) } },
  }
  const exports = {}
  const sandbox = { exports, URL, URLSearchParams, AbortController, TypeError, DOMException, performance: clock, window,
    require(name) { assert.equal(name, '../config_'); return { CONFIG: config } },
    async fetch(url, options) {
      calls.push({ url, options })
      const next = replies.shift()
      assert.ok(next, 'unexpected HTTP request')
      return { ok: next.status < 400, status: next.status, async json() { return next.body } }
    },
  }
  vm.runInNewContext(compiled, sandbox)
  return { api: exports, window, calls }
}
const joined = { status: 200, body: { status: 'ok', data: { revision: 1, control_epoch: 1, session_id: 'session', host_id: 1, app_id: 2, connection_token: 'own-connection', connection: { connection_id: 'client', role: 'viewer' }, audio: { microphone_enabled: true } } } }
const ticket = { status: 200, body: { status: 'ok', data: { ticket: 'media-admission', expires_at: 'later', role: 'viewer' } } }

test('delayed heartbeat cannot restore authority from an older control epoch', async () => {
  const newer = structuredClone(joined), older = structuredClone(joined)
  Object.assign(newer.body.data, { revision: 12, control_epoch: 4, connection_token: 'new-token' })
  Object.assign(older.body.data, { revision: 11, control_epoch: 3 })
  older.body.data.connection.role = 'controller'
  const { api, calls } = browser([joined, ticket, newer, older])
  const access = await api.acquireMediaAccess(1, 2)
  await api.mediaHeartbeat(access, true, false)
  await api.mediaHeartbeat(access, true, false)
  assert.deepEqual(calls.filter(call => call.url.endsWith('/heartbeat')).map(call => JSON.parse(call.options.body)), [
    { microphone: true, microphone_live: false, control_epoch: 1 },
    { microphone: true, microphone_live: false, control_epoch: 4 },
  ])
  assert.equal(access.role, 'viewer')
  assert.equal(access.controlEpoch, 4)
  assert.equal(access.revision, 12)
  assert.equal(access.bearer, 'new-token')
})

test('only a validated control reply advances the monotonic deadline', async () => {
  let now = 1000
  const newer = structuredClone(joined)
  newer.body.data.revision = 2
  const { api } = browser([joined, ticket, newer, joined, { status: 503, body: { status: 'error' } }, ticket],
    undefined, { now: () => now })
  const access = await api.acquireMediaAccess(1, 2)
  assert.equal(access.authorityExpiresAt, 13000)
  now = 1500
  assert.equal(await api.mediaHeartbeat(access, false, false), true)
  now = 2000
  assert.equal(await api.mediaHeartbeat(access, false, false), false)
  now = 2500
  await assert.rejects(api.mediaHeartbeat(access, false, false), api.transientMediaAccessError)
  await api.refreshMediaTicket(access)
  assert.equal(access.authorityExpiresAt, 13500)
  now = 13499
  assert.equal(api.mediaAuthorityFresh(access), true)
  now = 13500
  assert.equal(api.mediaAuthorityFresh(access), false)
  assert.equal(api.transientMediaAccessError(new TypeError('network unavailable')), true)
  assert.equal(api.transientMediaAccessError(new DOMException('timeout', 'AbortError')), true)
  assert.equal(api.transientMediaAccessError(new api.MediaAccessError('bad snapshot', 502, 'INVALID_AUTHORITY')), false)
  assert.equal(api.terminalMediaAccessError(new api.MediaAccessError('access revoked', 403)), true)
})

test('malformed authority snapshots cannot replace credentials or grant microphone access', async () => {
  for (const change of [
    { revision: undefined }, { revision: -1 }, { revision: 1.5 },
    { revision: Number.MAX_SAFE_INTEGER + 1 }, { control_epoch: undefined },
    { control_epoch: -1 }, { control_epoch: 0.5 }, { connection_token: '' },
    { connection_token: 42 }, { session_id: 42 },
    { connection: { connection_id: 'client', role: 'administrator' } },
    { audio: { microphone_enabled: 'true' } },
  ]) {
    const invalid = structuredClone(joined)
    Object.assign(invalid.body.data, change)
    const { api, calls } = browser([joined, ticket, invalid])
    const access = await api.acquireMediaAccess(1, 2), before = { ...access }
    await assert.rejects(api.resumeMediaAccess(access), error => error instanceof api.MediaAccessError && error.status === 502)
    assert.deepEqual({ ...access }, before)
    assert.equal(calls.length, 3, 'invalid resume cannot obtain a media ticket')
  }
})

test('newer revision cannot roll back the control epoch', async () => {
  const invalid = structuredClone(joined)
  invalid.body.data.revision = 3
  const { api } = browser([joined, ticket, invalid])
  const access = await api.acquireMediaAccess(1, 2)
  access.revision = 2; access.controlEpoch = 2
  await assert.rejects(api.mediaHeartbeat(access, true, false), /epoch regressed/)
  assert.equal(access.controlEpoch, 2)
  assert.equal(access.revision, 2)
})

test('join with missing authority version releases its allocated connection', async () => {
  const invalid = structuredClone(joined)
  delete invalid.body.data.control_epoch
  const { api, calls } = browser([invalid, { status: 200, body: { status: 'ok', data: {} } }])
  await assert.rejects(api.acquireMediaAccess(1, 2), /Invalid connection authority/)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].options.method, 'DELETE')
  assert.equal(calls[1].options.headers.Authorization, 'Bearer own-connection')
})

test('admission uses configured origin and distinct credentials, scrubs URL secrets', async () => {
  const { api, window, calls } = browser([joined, ticket])
  const access = await api.acquireMediaAccess(1, 2)
  assert.equal(access.bearer, 'own-connection')
  assert.equal(access.ticket, 'media-admission')
  assert.equal(calls[0].url, 'https://control.example/api/v1/client-sessions/join')
  assert.equal(calls[0].options.headers.Authorization, 'Bearer short-invitation')
  assert.deepEqual(JSON.parse(calls[0].options.body), { client_type: 'web' })
  assert.equal(calls[1].options.headers.Authorization, 'Bearer own-connection')
  assert.equal(calls[1].options.cache, 'no-store')
  assert.equal(window.location.hash, '')
  assert.equal(window.location.searchParams.has('mediaControlToken'), false)
  assert.equal(window.location.searchParams.has('mediaControlUrl'), false)
  assert.equal(JSON.stringify(calls).includes('old-admin'), false)
})

test('wrong application invitation releases the newly allocated connection', async () => {
  const { api, calls } = browser([joined, { status: 200, body: { status: 'ok', data: {} } }])
  await assert.rejects(api.acquireMediaAccess(99, 2), /does not match/)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].options.method, 'DELETE')
  assert.equal(calls[1].options.headers.Authorization, 'Bearer own-connection')
})

test('heartbeat rotates connection credential and reflects authoritative role', async () => {
  const renewed = structuredClone(joined)
  renewed.body.data.connection_token = 'renewed-connection'
  renewed.body.data.connection.role = 'controller'
  renewed.body.data.audio.microphone_enabled = false
  const { api, calls } = browser([joined, ticket, renewed, ticket])
  const access = await api.acquireMediaAccess(1, 2)
  await api.mediaHeartbeat(access, true, true)
  assert.equal(access.bearer, 'renewed-connection')
  assert.equal(access.role, 'controller')
  assert.equal(access.microphoneEnabled, false)
  await api.refreshMediaTicket(access)
  assert.equal(calls[3].options.headers.Authorization, 'Bearer renewed-connection')
  assert.equal(access.role, 'controller', 'ticket refresh must not overwrite connection authority')
  assert.equal(calls.filter(call => call.url.endsWith('/join')).length, 1)
})

test('revocation remains a typed terminal authorization failure', async () => {
  const { api } = browser([joined, ticket, { status: 410, body: { status: 'error', message: 'revoked' } }])
  const access = await api.acquireMediaAccess(1, 2)
  await assert.rejects(api.mediaHeartbeat(access, false, false), error => error instanceof api.MediaAccessError && error.status === 410)
})

test('resume renews the same connection and replaces controller authority before ticket refresh', async () => {
  const resumed = structuredClone(joined)
  resumed.body.data.connection_token = 'resumed-connection'
  const { api, calls } = browser([joined, ticket, resumed, ticket])
  const access = await api.acquireMediaAccess(1, 2)
  access.role = 'controller'
  assert.equal(await api.resumeMediaAccess(access), true)
  assert.equal(access.connectionId, 'client')
  assert.equal(access.role, 'viewer')
  assert.equal(access.bearer, 'resumed-connection')
  assert.equal(calls[2].url, 'https://control.example/api/v1/client-sessions/session/connections/client/resume')
  assert.equal(calls[2].options.headers.Authorization, 'Bearer own-connection')
  assert.equal(calls.length, 3, 'resuming control does not request a media ticket')
  await api.refreshMediaTicket(access)
  assert.equal(calls[3].options.headers.Authorization, 'Bearer resumed-connection')
  assert.equal(calls.filter(call => call.url.endsWith('/join')).length, 1)
})

test('revoked resume and mismatched identity cannot request another media ticket', async () => {
  const mismatch = structuredClone(joined)
  mismatch.body.data.connection.connection_id = 'different-client'
  for (const reply of [{ status: 410, body: { status: 'error', message: 'revoked' } }, mismatch]) {
    const { api, calls } = browser([joined, ticket, reply])
    const access = await api.acquireMediaAccess(1, 2)
    await assert.rejects(api.resumeMediaAccess(access), error => error instanceof api.MediaAccessError)
    assert.equal(calls.length, 3)
    assert.equal(access.bearer, 'own-connection')
  }
})

test('ticket failure after resume still retains the new viewer authority', async () => {
  const { api } = browser([joined, ticket, joined, { status: 503, body: { status: 'error' } }])
  const access = await api.acquireMediaAccess(1, 2)
  access.role = 'controller'
  assert.equal(await api.resumeMediaAccess(access), true)
  await assert.rejects(api.refreshMediaTicket(access))
  assert.equal(access.role, 'viewer')
})

test('missing invitation or insecure control configuration never forwards credentials', async () => {
  for (const control of [null, 'http://control.example', 'https://user:secret@control.example']) {
    const { api, calls } = browser([], { managed_streaming: true, control_plane_url: control })
    await assert.rejects(api.acquireMediaAccess(1, 2))
    assert.equal(calls.length, 0)
  }
  const { api, window, calls } = browser([])
  window.location.hash = ''
  await assert.rejects(api.acquireMediaAccess(1, 2), /new viewing link/)
  assert.equal(calls.length, 0)
})

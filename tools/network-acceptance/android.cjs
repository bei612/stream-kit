'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {Resolver} = require('node:dns/promises');
const {execFileSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');
const {androidParticipant} = require('../../scripts/lib/android-input-acceptance.cjs');

module.exports = function androidMigration({scratch, api, report, save, hostname, serial}) {
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(serial, 'emulator-5580');
  assert.match(hostname, /^[a-z0-9-]+\.test$/);
  const adb = path.join(process.env.ANDROID_HOME, 'platform-tools/adb');
  const provenance = JSON.parse(fs.readFileSync('artifacts/android-input-evidence/provenance.json'));
  assert.equal(provenance.apk_source_commit, report.runtime_commit, 'Server and signed Android APK must share source');
  assert.equal(provenance.apk_signature_verified, true);
  const state = report.android_server_migration = {passed:false, apk_sha256:provenance.apk_sha256, hostname, connection_interruption_observed:false};
  const android = androidParticipant({adb, serial, report, save, watchHostname:hostname});
  const resolver = new Resolver({timeout:1500, tries:1});
  resolver.setServers([process.env.STREAM_KIT_NETWORK_ANDROID_RESOLVER]);
  let active = false, original;

  async function androidDns(address) {
    const deadline = Date.now() + 25000;
    do {
      const answers = await resolver.resolve4(hostname).catch(() => []);
      if (answers.length !== 1 || answers[0] !== address) { await delay(400); continue; }
      state.resolver_last_ip = answers[0];save();
      const output = execFileSync(adb, ['-s', serial, 'shell', `ping -c 1 -W 1 ${hostname} || true`],
        {encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']});
      const observed = output.match(/^PING\s+\S+\s+\(([\d.]+)\)/m)?.[1];
      if (observed === address) return observed;
      await delay(400);
    } while (Date.now() < deadline);
    throw Error(state.resolver_last_ip === address ? 'Android system DNS did not resolve the expected fixture IPv4' : 'Fixture DNS did not publish the expected IPv4');
  }

  async function connectedViewer() {
    const sessions = await api('/stream-sessions');
    const connected = sessions.flatMap(session => Object.values(session.connections)
      .filter(connection => connection.client_type === 'android' && connection.state === 'connected')
      .map(connection => ({session, connection})));
    assert.equal(connected.length, 1, 'Expected one connected Android participant');
    const [{session, connection}] = connected;
    assert.ok(Object.values(session.connections).some(client => client.client_type === 'web' && client.state === 'connected'),
      'Web and Android must share the session');
    assert.equal(connection.role, 'viewer');
    assert.equal(connection.microphone_live, false);
    assert.ok(session.native_instance_id);
    return {session:session.session_id, renderer:session.native_instance_id, connection:connection.connection_id};
  }

  async function freshMedia() {
    const deadline = Date.now() + 65000;
    let reason;
    while (Date.now() < deadline) {
      const samples = await android.mediaStatistics(Math.min(35000, deadline - Date.now()));
      if (samples.available && samples.audio_fresh && samples.video_fresh && samples.audio_packets > 0 && samples.video_frames > 0)
        return {frames:samples.video_frames, audio_packets:samples.audio_packets};
      reason = samples.reason;
      await delay(300);
    }
    throw Error(`Android did not report fresh decoded video and audio (${reason})`);
  }

  return {
    async start(watchPath, address) {
      state.before = {ipv4:await androidDns(address), version_code:android.installedPackage().version};save();
      const link = new URL(watchPath, `https://${hostname}:19000`).href;
      active = true;
      await android.connect(link);
      original = await connectedViewer();
      Object.assign(state.before, await freshMedia());save();
    },
    async disconnected() {
      await android.waitForState('reconnecting', 35000);
      state.connection_interruption_observed = true;save();
    },
    publishAddress(address) {
      const destination = path.join(scratch, 'dns-records/server');
      const pending = path.join(scratch, 'next-android-dns');
      fs.writeFileSync(pending, `${address} ${hostname}\n`, {mode:0o644});
      fs.renameSync(pending, destination);
    },
    async recover(address) {
      state.after = {ipv4:await androidDns(address)};save();
      await android.role(false);
      assert.deepEqual(await connectedViewer(), original, 'Android recovery changed the connection or upstream renderer');
      Object.assign(state.after, await freshMedia());
      state.recovered_without_relaunch = true;
      state.connection_and_native_instance_preserved = true;
      state.passed = true;save();
    },
    close() { if (active) android.close(); },
  };
};

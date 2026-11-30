'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {measureGuestPlayout} = require('../android/emulator-playout-observation.cjs');

async function verifyWebMicrophoneToAndroid({android, adb, serial, page, api, sessionId,
  audioProbe, captureDevice, grpcConfig, report, save, frequency}) {
  const state = report.web_microphone_to_android = {passed: false, frequency_hz: frequency};
  const endpoint = `/stream-sessions/${sessionId}`;
  const controller = `${endpoint}/controller`;
  const web = await page.evaluate(() => window.app.getStream().mediaAccess.connectionId);
  const initial = await api(endpoint);
  assert.equal(Object.keys(initial.connections).length, 2);
  assert.equal(initial.connections[web]?.role, 'viewer');
  assert.equal(initial.controller_connection_id || '', '');
  assert.equal(initial.audio.broadcast_controller_microphone, true);
  await android.role(false);

  async function command(name, args) {
    const response = await audioProbe.command(name, args);
    assert.ok(!response.error, `Native recorder rejected ${name}`);
    return response.data;
  }

  async function captureTarget() {
    await command('capture', {device_id: captureDevice});
    try {
      const deadline = Date.now() + 4000;
      let status = await command('status');
      while (status.captured_frames < 96000 && Date.now() < deadline) {
        await delay(100);
        status = await command('status');
      }
      assert.ok(status.captured_frames >= 96000 && !status.error, 'Native target did not record two seconds of PCM');
    }
    finally { await command('stop_capture'); }
    const status = await command('status');
    assert.equal(status.dropped_frames, 0);
    const signal = await command('analyze', {frequency_hz: frequency});
    assert.ok(signal.analyzed_frames >= 96000, 'Expected at least two seconds of target recording');
    assert.ok(Number.isFinite(signal.median_amplitude), 'The native recorder must report median tone amplitude');
    return {frames: signal.analyzed_frames, dropped_frames: status.dropped_frames, amplitude: signal.median_amplitude};
  }

  async function observe(phase) {
    const measures = await Promise.allSettled([captureTarget(), measureGuestPlayout({
      tool: process.env.STREAM_KIT_GUEST_PLAYOUT_TOOL, adb, serial,
      output: path.dirname(grpcConfig), frequency, referenceFrequency: 997,
    })]);
    for (const result of measures) if (result.status === 'rejected') throw result.reason;
    const [target, playout] = measures.map(result => result.value);
    state[phase] = {target, android: {frames: playout.frames, pcm_saved: playout.pcm_saved,
      wall_clock_limit_seconds: playout.wall_clock_limit_seconds,
      analysis_window: playout.analysis_window,
      microphone_amplitude: playout.median_amplitude, program_amplitude: playout.reference_median_amplitude}};
    save();
    assert.ok(playout.frames >= 192000, 'Expected at least four seconds of Android mixer playback');
    assert.ok(playout.reference_median_amplitude > 0.01, `Android program audio missing in ${phase}`);
    return state[phase];
  }

  const baseline = await observe('viewer');
  await api(`${controller}/${web}`, 'POST');
  let authorized;
  try {
    await page.waitForFunction(() => window.app.getStream().mediaAccess.role === 'controller', null, {timeout: 8000});
    await page.keyboard.press('KeyK');
    await page.waitForFunction(() => window.app.getStream().getMicrophoneListener()?.isLive(), null, {timeout: 8000});
    const active = await api(endpoint);
    assert.equal(active.controller_connection_id, web);
    assert.ok(active.control_epoch > initial.control_epoch);
    state.authorized_control_epoch = active.control_epoch;
    await android.role(false);
    authorized = await observe('web_controller');
  } finally {
    await api(controller, 'DELETE');
  }
  await page.waitForFunction(() => {
    const stream = window.app.getStream();
    return stream.mediaAccess.role === 'viewer' && !stream.getMicrophoneListener()?.isLive();
  }, null, {timeout: 8000});
  const cleared = await api(endpoint);
  assert.equal(cleared.controller_connection_id || '', '');
  assert.ok(cleared.control_epoch > state.authorized_control_epoch);
  state.revoked_control_epoch = cleared.control_epoch;
  const revoked = await observe('web_revoked');
  assert.ok(baseline.target.amplitude < 0.001 && baseline.android.microphone_amplitude < 0.001,
    'Microphone frequency exceeded the quiet threshold before control was granted');
  assert.ok(authorized.target.amplitude > 0.003, 'Web microphone missing from native target');
  assert.ok(authorized.android.microphone_amplitude > 0.003, 'Web microphone missing from Android mixer');
  assert.ok(revoked.target.amplitude < 0.001 && revoked.android.microphone_amplitude < 0.001,
    'Revoked Web microphone remains audible');
  state.passed = true;
  save();
  return {baseline: state.viewer.target, web_controller: state.web_controller.target, web_revoked: state.web_revoked.target};
}

module.exports = {verifyWebMicrophoneToAndroid};

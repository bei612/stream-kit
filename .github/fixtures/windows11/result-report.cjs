const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');

const [manifestFile, resultFile, rawExit, mode] = process.argv.slice(2);
assert.ok(manifestFile && resultFile && /^\d+$/.test(rawExit) &&
  ['stage', 'resume', 'diagnostics'].includes(mode), 'Invalid guest report arguments');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const measurement = value => value && {
  captured_frames: value.captured_frames,
  tone_amplitude: value.tone_amplitude,
  rms: value.rms,
  peak: value.peak,
  quiet: value.quiet,
};
const manifest = read(manifestFile);
const resultBytes = fs.readFileSync(resultFile);
const result = JSON.parse(resultBytes.toString('utf8'));
const exitCode = Number(rawExit);
assert.equal(result.commit, manifest.commit, 'Guest result source mismatch');
assert.equal(result.installer_sha256, manifest.file.sha256, 'Guest result installer mismatch');
assert.ok(
  (result.phase === 'awaiting_baseline_reboot' && mode === 'stage' && exitCode === 0 && result.passed === false) ||
  (result.phase === 'awaiting_reboot' && (mode === 'stage' ||
    (mode === 'resume' && result.installer_upgrade?.baseline_reboot?.checkpoint_sha256)) &&
    exitCode === 0 && result.passed === false) ||
  (result.phase === 'completed' && exitCode === 0 && result.passed === true) ||
  (result.phase === 'failed' && exitCode !== 0 && result.passed === false),
  'Acceptance exited without a valid result for its phase',
);
const pair = result.pair;
const captureErrorKinds = ['xrun', 'other_capture_error', 'not_found', 'unavailable'];
const pacing = result.pcm_playback_pacing;
const validPacing = pacing && Number.isSafeInteger(pacing.overruns) && pacing.overruns >= 0 &&
  Number.isSafeInteger(pacing.maximum_lateness_us) && pacing.maximum_lateness_us >= 0 &&
  typeof pacing.time_limit_reached === 'boolean';
const report = {
  phase: result.phase,
  passed: result.passed,
  error: result.error ?? null,
  exit_code: exitCode,
  commit: result.commit,
  installer_source_commit: result.installer_source_commit,
  installer_sha256: result.installer_sha256,
  install_exit: result.install_exit,
  installer_upgrade: result.installer_upgrade,
  pre_reboot: result.pre_reboot,
  post_reboot: result.post_reboot,
  admin_login: result.admin_login,
  defaults_preserved: result.defaults_preserved,
  audio_default_observations: result.audio_default_observations,
  pcm_frames: pair?.captured_frames,
  pcm_dropped: pair?.target?.dropped_frames,
  pcm_verification: pair && {
    passed: pair.passed,
    submitted_packets: pair.submitted_packets,
    first_error_after_frames: pair.first_error_after_frames,
    capture_error_kind: captureErrorKinds.includes(result.pcm_capture_error_kind) ? result.pcm_capture_error_kind : undefined,
    playback_pacing: validPacing ? {overruns: pacing.overruns, maximum_lateness_us: pacing.maximum_lateness_us,
      time_limit_reached: pacing.time_limit_reached} : undefined,
    baseline: measurement(pair.baseline),
    tone: measurement(pair.tone),
    after_clear: measurement(pair.after_clear),
    target: pair.target && {
      device_open: pair.target.device_open,
      device_sample_frames: pair.target.device_sample_frames,
      xruns: pair.target.xruns,
      realtime_denied: pair.target.realtime_denied,
      has_error: pair.target.error != null,
    },
    closed_after_drop: pair.closed_after_drop,
  },
  scm_restarted: result.scm_restarted,
  scm_crash_recovery: result.scm_crash_recovery,
  service_after_restart: result.service_after_restart,
  gateway_restarted: result.gateway_restarted,
  uninstall_exit: result.uninstall_exit,
  service_removed: result.service_removed,
  data_preserved: result.data_preserved,
  reboot_checkpoint_sha256: result.phase === 'awaiting_reboot'
    ? createHash('sha256').update(resultBytes).digest('hex')
    : result.checkpoint_sha256,
  baseline_checkpoint_sha256: result.phase === 'awaiting_baseline_reboot'
    ? createHash('sha256').update(resultBytes).digest('hex')
    : result.installer_upgrade?.baseline_reboot?.checkpoint_sha256,
  cleanup_stage: result.cleanup_stage,
  cleanup_error: result.cleanup_error,
  lan_address_change: result.lan_address_change,
  diagnostics: mode === 'diagnostics' ? JSON.parse(fs.readFileSync(0, 'utf8')) : null,
};
if (report.diagnostics && result.runtime_startup_failure) {
  report.diagnostics.runtime_startup = result.runtime_startup_failure;
}
const diagnoseInit = mode === 'stage' && result.phase === 'failed' && !result.installer_upgrade &&
  ![0, 3010].includes(result.install_exit);
const payload = Buffer.from(JSON.stringify(report), 'utf8').toString('base64');
console.log(`${result.phase} ${Number(diagnoseInit)} ${payload}`);

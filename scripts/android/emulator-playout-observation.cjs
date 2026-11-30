'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');

// Development-only QEMU output observation through the official emulator RPC.
// Keep only bounded numeric aggregates; never retain PCM or replace the native
// PulseAudio acceptance with this diagnostic. No input or volume state changes.
const RATE = 48000, WINDOW = 4800, MAX_FRAMES = RATE * 10;
// Actual mixer captures contain unrelated tones. Taper each analysis window
// to limit spectral leakage (Harris, doi:10.1109/PROC.1978.10837).
const hann = Float64Array.from({length: WINDOW}, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / WINDOW));
const windowWeight = hann.reduce((sum, weight) => sum + weight, 0);

function createToneMetrics(frequency = 997) {
  let frames = 0, count = 0, square = 0, peak = 0, real = 0, imaginary = 0;
  let remainder = null;
  const windows = [];
  return {
    consume(bytes) {
      if (!Buffer.isBuffer(bytes)) throw Error('INVALID_AUDIO_BYTES');
      if (frames + Math.floor((bytes.length + (remainder === null ? 0 : 1)) / 2) > MAX_FRAMES)
        throw Error('AUDIO_OBSERVATION_LIMIT');
      const data = remainder === null ? bytes : Buffer.concat([Buffer.from([remainder]), bytes]);
      let offset = 0;
      for (; offset + 1 < data.length; offset += 2) {
        const value = data.readInt16LE(offset) / 32768;
        const angle = 2 * Math.PI * frequency * count / RATE;
        const weighted = value * hann[count];
        real += weighted * Math.cos(angle); imaginary += weighted * Math.sin(angle);
        square += value * value; peak = Math.max(peak, Math.abs(value));
        frames++; count++;
        if (count === WINDOW) {
          windows.push({ frames: count, amplitude: 2 * Math.hypot(real, imaginary) / windowWeight,
            rms: Math.sqrt(square / count), peak });
          count = 0; square = 0; peak = 0; real = 0; imaginary = 0;
        }
      }
      remainder = offset < data.length ? data[offset] : null;
    },
    result() {
      const amplitudes = windows.map(window => window.amplitude).sort((a,b) => a-b);
      const middle = Math.floor(amplitudes.length / 2);
      return { frames, partial_window_frames: count, incomplete_sample_bytes: remainder === null ? 0 : 1,
        frequency_hz: frequency, analysis_window: 'hann',
        median_amplitude: amplitudes.length ? (amplitudes[middle] + amplitudes[Math.floor((amplitudes.length-1)/2)]) / 2 : null,
        windows: windows.map(window => ({ ...window })) };
    },
  };
}

function measurePlaybackWav(bytes, frequency = 997) {
  assert.ok(bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF'
    && bytes.toString('ascii', 8, 12) === 'WAVE', 'Expected bounded PCM WAV');
  let format, audio;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const tag = bytes.toString('ascii', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const start = offset + 8, end = start + length;
    assert.ok(end <= bytes.length, 'Truncated WAV chunk');
    if (tag === 'fmt ') format = bytes.subarray(start, end);
    if (tag === 'data') audio = bytes.subarray(start, end);
    offset = end + (length % 2);
  }
  assert.ok(format?.length >= 16 && format.readUInt16LE(0) === 1
    && format.readUInt32LE(4) === RATE && format.readUInt16LE(14) === 16 && audio, 'Expected 48 kHz signed PCM');
  const channels = format.readUInt16LE(2);
  assert.ok((channels === 1 || channels === 2) && audio.length % (channels * 2) === 0
    && audio.length <= MAX_FRAMES * channels * 2, 'Invalid WAV channel or frame count');
  const mono = channels === 1 ? audio : Buffer.alloc(audio.length / 2);
  if (channels === 2) {
    for (let offset = 0; offset < audio.length; offset += 4) {
      mono.writeInt16LE(Math.round((audio.readInt16LE(offset) + audio.readInt16LE(offset + 2)) / 2), offset / 2);
    }
  }
  const metrics = createToneMetrics(frequency);
  metrics.consume(mono);
  return {...metrics.result(), capture_channels: channels};
}

async function measureGuestPlayout({tool, adb, serial, output, frequency = 997, referenceFrequency}) {
  const hostedLinux = process.platform === 'linux' && process.env.GITHUB_ACTIONS === 'true'
    && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
  assert.ok(process.platform === 'win32' || hostedLinux, 'Playback capture requires an owned test guest');
  const guest = hostedLinux ? {serial: 'emulator-5580', name: 'StreamKit_Audio_CI'}
    : {serial: 'emulator-5582', name: 'StreamKit_AudioFixture'};
  assert.equal(serial, guest.serial);
  const adbArgs = ['-s', serial, 'emu', 'avd', 'name'];
  const exec = promisify(execFile);
  const {stdout} = await exec(adb, adbArgs, {timeout: 5000, windowsHide: true});
  assert.equal(stdout.split(/\r?\n/)[0].trim(), guest.name);
  // A hosted guest can produce PCM slower than real time. Keep the required
  // measured frame count and give that capture a larger wall-clock allowance.
  const captureSeconds = hostedLinux ? 8 : 5;
  const directory = fs.mkdtempSync(path.join(output, 'guest-playout-'));
  const wav = path.join(directory, 'playout.wav');
  try {
    await exec(tool, ['--serial', serial, '--no-window', '--no-video', '--no-control', '--no-playback',
      '--audio-source=playback', '--audio-dup', '--require-audio', '--audio-codec=raw', `--time-limit=${captureSeconds}`,
      '--record', wav], {timeout: (captureSeconds + 10) * 1000, windowsHide: true, maxBuffer: 128 * 1024,
      env: {...process.env, ADB: path.resolve(adb), SCRCPY_SERVER_PATH: path.join(path.dirname(tool), 'scrcpy-server')}});
    assert.ok(fs.statSync(wav).size <= MAX_FRAMES * 4 + 4096, 'Guest playback recording exceeds the test budget');
    const bytes = fs.readFileSync(wav);
    const metrics = measurePlaybackWav(bytes, frequency);
    return {source: 'Android playback mixer via scrcpy in the owned AVD', rpc_error_code: null, failure: null,
      wall_clock_limit_seconds: captureSeconds,
      pcm_saved: false, ...metrics, ...(referenceFrequency === undefined ? {} : {
        reference_median_amplitude: measurePlaybackWav(bytes, referenceFrequency).median_amplitude,
      })};
  } finally {
    fs.rmSync(wav, {force: true});
    fs.rmdirSync(directory);
  }
}

function observeEmulatorPlayout(client, metadata, frequency = 997) {
  const metrics = createToneMetrics(frequency);
  const started = Date.now();
  let ended = false, canceled = false, rpcError = null, failure = null, resolveEnded;
  const finished = new Promise(resolve => { resolveEnded = resolve; });
  const stream = client.streamAudio({ samplingRate: String(RATE), channels: 0, format: 1 },
    metadata, { deadline: started + 7000 });
  stream.on('data', packet => {
    if (canceled || failure) return;
    try {
      if (Number(packet.format?.samplingRate) !== RATE || packet.format?.channels !== 0 || packet.format?.format !== 1)
        throw Error('UNEXPECTED_AUDIO_FORMAT');
      metrics.consume(packet.audio);
    } catch (error) { failure = error.message; canceled = true; stream.cancel(); }
  });
  stream.on('error', error => { if (!(canceled && error.code === 1)) rpcError = Number.isInteger(error.code) ? error.code : -1; });
  stream.on('end', () => { ended = true; resolveEnded(); });
  return async () => {
    const stopped = Date.now();
    canceled = true; stream.cancel();
    let timer;
    try { await Promise.race([finished, new Promise(resolve => { timer = setTimeout(resolve, 1000); })]); }
    finally { clearTimeout(timer); }
    const result = metrics.result();
    return { diagnostic_only: true, source: 'Official emulator streamAudio; not application pre-write PCM',
      started_at_ms: started, stopped_at_ms: stopped, sample_rate: RATE, channels: 1, format: 'S16LE',
      rpc_error_code: rpcError, failure, stream_ended: ended, pcm_saved: false, ...result,
      ...(frequency === 997 ? { program_997_median: result.median_amplitude } : {}) };
  };
}

module.exports = { createToneMetrics, measurePlaybackWav, measureGuestPlayout, observeEmulatorPlayout };

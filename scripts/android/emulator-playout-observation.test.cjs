'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createToneMetrics, measurePlaybackWav } = require('./emulator-playout-observation.cjs');

test('actual S16 bytes retain tone amplitude across arbitrary packet boundaries', () => {
  const pcm = Buffer.alloc(48000 * 2);
  for (let index = 0; index < 48000; index++)
    pcm.writeInt16LE(Math.round(0.08 * 32767 * Math.sin(2 * Math.PI * 997 * index / 48000)), index * 2);
  const metrics = createToneMetrics();
  for (let offset = 0; offset < pcm.length; offset += 127) metrics.consume(pcm.subarray(offset, offset+127));
  const result = metrics.result();
  assert.equal(result.frames, 48000); assert.equal(result.windows.length, 10);
  assert.equal(result.incomplete_sample_bytes, 0); assert.equal(result.partial_window_frames, 0);
  for (const window of result.windows) {
    assert.ok(Math.abs(window.amplitude-0.08) < 0.0002);
    assert.ok(Math.abs(window.rms-0.08/Math.sqrt(2)) < 0.0002);
  }
  assert.ok(Math.abs(result.median_amplitude-0.08) < 0.0002);
});

test('empty and silent input cannot become a positive tone observation; memory is bounded', () => {
  const metrics = createToneMetrics();
  assert.equal(metrics.result().median_amplitude, null);
  metrics.consume(Buffer.alloc(480000 * 2 - 1));
  assert.equal(metrics.result().incomplete_sample_bytes, 1);
  metrics.consume(Buffer.alloc(1));
  assert.equal(metrics.result().median_amplitude, 0);
  assert.equal(metrics.result().windows.length, 100);
  assert.throws(() => metrics.consume(Buffer.alloc(2)), /AUDIO_OBSERVATION_LIMIT/);
});

test('mixer program audio does not mask a quiet microphone tone', () => {
  const pcm = Buffer.alloc(4800 * 2);
  const microphone = createToneMetrics(1499);
  const program = createToneMetrics(997);
  for (const amplitude of [0, 0.004]) {
    for (let frame = 0; frame < pcm.length / 2; frame++) {
      const time = frame / 48000;
      const sample = 0.45 * Math.sin(2 * Math.PI * 997 * time + 1.2)
        + amplitude * Math.sin(2 * Math.PI * 1499 * time + 0.3);
      pcm.writeInt16LE(Math.round(sample * 32767), frame * 2);
    }
    microphone.consume(pcm);
    program.consume(pcm);
  }
  const [quiet, audible] = microphone.result().windows;
  assert.ok(quiet.amplitude < 0.0001);
  assert.ok(Math.abs(audible.amplitude - 0.004) < 0.0001);
  assert.ok(Math.abs(program.result().median_amplitude - 0.45) < 0.0001);
});

test('guest stereo PCM retains the tone and truncated audio is rejected', () => {
  const sampleCount = 48000;
  const wave = Buffer.alloc(44 + sampleCount * 4);
  wave.write('RIFF');
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(2, 22);
  wave.writeUInt32LE(48000, 24);
  wave.writeUInt32LE(192000, 28);
  wave.writeUInt16LE(4, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(sampleCount * 4, 40);
  for (let frame = 0; frame < sampleCount; frame++) {
    const tone = Math.round(0.12 * 32767 * Math.sin(2 * Math.PI * 997 * frame / 48000));
    wave.writeInt16LE(tone, 44 + frame * 4);
    wave.writeInt16LE(tone, 46 + frame * 4);
  }
  const measured = measurePlaybackWav(wave);
  assert.equal(measured.capture_channels, 2);
  assert.equal(measured.frames, sampleCount);
  assert.ok(Math.abs(measured.median_amplitude - 0.12) < 0.0002);
  assert.throws(() => measurePlaybackWav(wave.subarray(0, -2)), /Truncated WAV/);
});

#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && $EUID != 0 ]]
[[ ${PULSE_SERVER:-} == unix:*/stream-kit-audio.*/native && -S ${PULSE_SERVER#unix:} ]]
[[ ${PULSE_SINK:-} == stream_kit_acceptance && ${PULSE_SOURCE:-} == stream_kit_capture ]]

runtime=artifacts/input-runtime/opt/stream-kit
commit=$(jq -er '.commit | strings | select(test("^[a-f0-9]{40}$"))' "$runtime/platform-manifest.json")

# Keep the actual native program sound separate from the microphone recorder.
# Both endpoints belong to test-audio-target-linux.sh's private PulseAudio daemon.
pactl load-module module-null-sink sink_name=stream_kit_program rate=48000 channels=2 >/dev/null
openbox > artifacts/audio-target/linux-window-manager.log 2>&1 &
window_manager=$!
trap 'kill "$window_manager" 2>/dev/null || true; wait "$window_manager" 2>/dev/null || true' EXIT

node scripts/accept-source-stream.cjs \
  --sunshine "$runtime/sunshine/sunshine" \
  --orchestrator "$runtime/orchestrator/orchestrator" \
  --gateway "$runtime/media-gateway/web-server" \
  --web-assets "$runtime/media-gateway/dist" \
  --example artifacts/input-example/x11-audio-program \
  --example-output stream_kit_program \
  --audio-probe artifacts/input-example/audio-probe \
  --target-render-device pulseaudio:stream_kit_acceptance \
  --target-capture-device pulseaudio:stream_kit_capture \
  --expected-control-commit "$commit" \
  --microphone-tone --microphone-source file --hold-seconds 0 --clients 2

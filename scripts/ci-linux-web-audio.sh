#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && $EUID != 0 ]]
[[ ${PULSE_SERVER:-} == unix:*/stream-kit-audio.*/native && -S ${PULSE_SERVER#unix:} ]]
[[ ${PULSE_SINK:-} == stream_kit_acceptance && ${PULSE_SOURCE:-} == stream_kit_capture ]]

runtime=artifacts/input-runtime/opt/stream-kit
commit=$(jq -er '.commit | strings | select(test("^[a-f0-9]{40}$"))' "$runtime/platform-manifest.json")
runtime_executable() {
  local component="$1" executable
  executable=$(jq -er --arg component "$component" '.linux[$component].executable | strings' orchestrator/internal/bundle/layouts.json)
  test -x "$runtime/$component/$executable"
  printf '%s\n' "$runtime/$component/$executable"
}
sunshine=$(runtime_executable sunshine)
orchestrator=$(runtime_executable orchestrator)
gateway=$(runtime_executable media-gateway)

# Keep captured program audio, browser playback, and the native microphone
# return on three distinct sinks in the private PulseAudio daemon.
pactl load-module module-null-sink sink_name=stream_kit_program rate=48000 channels=2 >/dev/null
pactl load-module module-null-sink sink_name=stream_kit_browser rate=48000 channels=2 >/dev/null
node scripts/accept-example-audio.cjs artifacts/input-example/audio-probe \
  pulseaudio:stream_kit_acceptance pulseaudio:stream_kit_capture
openbox > artifacts/audio-target/linux-window-manager.log 2>&1 &
window_manager=$!
trap 'kill "$window_manager" 2>/dev/null || true; wait "$window_manager" 2>/dev/null || true' EXIT

PULSE_SINK=stream_kit_browser node scripts/accept-source-stream.cjs \
  --sunshine "$sunshine" \
  --orchestrator "$orchestrator" \
  --gateway "$gateway" \
  --web-assets "$runtime/media-gateway/dist" \
  --example artifacts/input-example/x11-audio-program \
  --example-output stream_kit_program \
  --audio-probe artifacts/input-example/audio-probe \
  --target-render-device pulseaudio:stream_kit_acceptance \
  --target-capture-device pulseaudio:stream_kit_capture \
  --expected-control-commit "$commit" \
  --microphone-tone --microphone-source file --observe-pulse-target --hold-seconds 0 --clients 2

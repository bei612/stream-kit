//! Explicit endpoint acceptance: emits a quiet 997 Hz test tone into the named
//! render device and verifies it on the named capture device. Never selects defaults.
use crate::{AudioTarget, EndpointPair, FRAME_SAMPLES};
use cpal::{
    DeviceId, SampleFormat,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

const TONE_PACKET_INTERVAL: Duration = Duration::from_millis(20);
const TONE_TIME_LIMIT: Duration = Duration::from_secs(5);

fn next_tone_deadline(scheduled: Instant, submitted_at: Instant) -> Instant {
    let next = scheduled + TONE_PACKET_INTERVAL;
    if submitted_at >= next {
        // A live source cannot send its elapsed audio time in a burst.
        submitted_at + TONE_PACKET_INTERVAL
    } else {
        next
    }
}

#[derive(Default)]
struct Measurement {
    frames: u64,
    sine: f64,
    cosine: f64,
    energy: f64,
    peak: f64,
}

impl Measurement {
    fn sample(&mut self, sample: f64) {
        let phase = self.frames as f64 * std::f64::consts::TAU * 997.0 / 48_000.0;
        self.sine += sample * phase.sin();
        self.cosine += sample * phase.cos();
        self.energy += sample * sample;
        self.peak = self.peak.max(sample.abs());
        self.frames += 1;
    }

    fn amplitude(&self) -> f64 {
        2.0 * self.sine.hypot(self.cosine) / self.frames.max(1) as f64
    }

    fn rms(&self) -> f64 {
        (self.energy / self.frames.max(1) as f64).sqrt()
    }

    fn quiet(&self) -> bool {
        self.frames >= 12_000 && self.rms() < 0.001 && self.peak < 0.003
    }

    fn report(&self) -> serde_json::Value {
        serde_json::json!({"captured_frames": self.frames, "tone_amplitude": self.amplitude(),
            "rms": self.rms(), "peak": self.peak, "quiet": self.quiet()})
    }
}

fn capture<T: cpal::SizedSample>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    result: Arc<Mutex<Measurement>>,
    failed: Arc<AtomicBool>,
    frames_received: Arc<AtomicU64>,
    first_error_frame: Arc<AtomicU64>,
) -> Result<cpal::Stream, cpal::Error>
where
    f32: cpal::FromSample<T>,
{
    let channels = config.channels as usize;
    let received = frames_received.clone();
    device.build_input_stream(
        config,
        move |samples: &[T], _| {
            received.fetch_add((samples.len() / channels) as u64, Ordering::Relaxed);
            if let Ok(mut result) = result.try_lock() {
                for frame in samples.chunks_exact(channels) {
                    let sample = <f32 as cpal::FromSample<T>>::from_sample_(frame[0]) as f64;
                    result.sample(sample);
                }
            }
        },
        move |error| {
            let _ = first_error_frame.compare_exchange(
                u64::MAX,
                frames_received.load(Ordering::Relaxed),
                Ordering::Relaxed,
                Ordering::Relaxed,
            );
            failed.store(true, Ordering::Release);
            eprintln!("capture error: {error}");
        },
        None,
    )
}

/// Actively checks explicit endpoints. The caller must secure exclusive ownership.
pub fn verify_pair(pair: &EndpointPair) -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    eprintln!("audio-pair: resolving explicit capture endpoint");
    let capture_id: DeviceId = pair.capture_device_id.parse()?;
    let host = cpal::host_from_id(capture_id.host())?;
    let device = host
        .device_by_id(&capture_id)
        .ok_or("capture device not found")?;
    let config = device
        .supported_input_configs()?
        .find(|config| {
            (1..=2).contains(&config.channels())
                && config.min_sample_rate() <= 48_000
                && config.max_sample_rate() >= 48_000
                && matches!(
                    config.sample_format(),
                    SampleFormat::F32 | SampleFormat::I16 | SampleFormat::I32
                )
        })
        .ok_or("capture format unsupported")?
        .with_sample_rate(48_000);
    let result = Arc::new(Mutex::new(Measurement::default()));
    let failed = Arc::new(AtomicBool::new(false));
    let frames_received = Arc::new(AtomicU64::new(0));
    let first_error_frame = Arc::new(AtomicU64::new(u64::MAX));
    eprintln!("audio-pair: opening capture stream");
    let sample_format = config.sample_format();
    let config = crate::recording_stream_config(capture_id.host(), &config);
    let stream = match sample_format {
        SampleFormat::F32 => capture::<f32>(
            &device,
            config,
            result.clone(),
            failed.clone(),
            frames_received.clone(),
            first_error_frame.clone(),
        )?,
        SampleFormat::I16 => capture::<i16>(
            &device,
            config,
            result.clone(),
            failed.clone(),
            frames_received.clone(),
            first_error_frame.clone(),
        )?,
        SampleFormat::I32 => capture::<i32>(
            &device,
            config,
            result.clone(),
            failed.clone(),
            frames_received.clone(),
            first_error_frame.clone(),
        )?,
        _ => return Err("capture format unsupported".into()),
    };
    eprintln!("audio-pair: opening render endpoint");
    let target = AudioTarget::open(pair)?;
    eprintln!("audio-pair: starting capture");
    stream.play()?;
    eprintln!("audio-pair: measuring baseline");
    // The explicit endpoint must first be quiet. Otherwise an unrelated source
    // could satisfy the tone check without proving this route is connected.
    std::thread::sleep(Duration::from_millis(300));
    *result.lock().map_err(|_| "capture measurement poisoned")? = Measurement::default();
    std::thread::sleep(Duration::from_millis(500));
    let baseline = std::mem::take(&mut *result.lock().map_err(|_| "capture measurement poisoned")?);
    let start = Instant::now();
    let mut scheduled = start;
    let time_limit = start + TONE_TIME_LIMIT;
    eprintln!("audio-pair: transmitting test tone");
    let mut submitted = 0;
    let mut pacing_overruns = 0;
    let mut maximum_lateness = Duration::ZERO;
    let mut exhausted = false;
    for packet in 0..150 {
        let mut samples = [0.0; FRAME_SAMPLES];
        for (i, stereo) in samples.as_chunks_mut::<2>().0.iter_mut().enumerate() {
            let sample = ((packet * 960 + i) as f64 * std::f64::consts::TAU * 997.0 / 48_000.0)
                .sin() as f32
                * 0.1;
            stereo.fill(sample);
        }
        if Instant::now() >= time_limit {
            exhausted = true;
            break;
        }
        if target.submit(&samples) {
            submitted += 1;
        }
        let submitted_at = Instant::now();
        let lateness = submitted_at.saturating_duration_since(scheduled);
        maximum_lateness = maximum_lateness.max(lateness);
        pacing_overruns += u32::from(lateness >= TONE_PACKET_INTERVAL);
        scheduled = next_tone_deadline(scheduled, submitted_at);
        if scheduled > time_limit {
            exhausted = true;
            break;
        }
        std::thread::sleep(scheduled.saturating_duration_since(Instant::now()));
    }
    target.clear();
    eprintln!(
        "audio-pair: playback pacing overruns={pacing_overruns} max_lateness_us={} time_limit_reached={exhausted}",
        maximum_lateness.as_micros()
    );
    eprintln!("audio-pair: measuring silence after clear");
    let tone = std::mem::take(&mut *result.lock().map_err(|_| "capture measurement poisoned")?);
    // Allow already-submitted OS audio buffers to drain before measuring. This
    // is a residual-audio check, not a claim of sample-accurate revocation.
    std::thread::sleep(Duration::from_millis(300));
    *result.lock().map_err(|_| "capture measurement poisoned")? = Measurement::default();
    std::thread::sleep(Duration::from_millis(500));
    // Acceptance owns a one-shot recording, not a resumable capture session.
    // Close it before taking the final measurement lock so no native callback
    // or worker survives a reported result.
    eprintln!("audio-pair: closing capture endpoint");
    drop(stream);
    let result = result.lock().map_err(|_| "capture measurement poisoned")?;
    let amplitude = tone.amplitude();
    let status = target.status();
    let monitor = target.monitor();
    eprintln!("audio-pair: closing render endpoint");
    drop(target);
    let closed_after_drop = !monitor.status().device_open;
    let passed = !exhausted
        && submitted >= 140
        && tone.frames > 48_000
        && amplitude > 0.01
        && baseline.quiet()
        && result.quiet()
        && status.device_open
        && closed_after_drop
        && !failed.load(Ordering::Acquire);
    eprintln!("audio-pair: endpoints closed; measurement complete");
    Ok(
        serde_json::json!({"passed": passed, "captured_frames": tone.frames,
        "tone": tone.report(), "first_error_after_frames": (first_error_frame.load(Ordering::Relaxed) != u64::MAX).then(|| first_error_frame.load(Ordering::Relaxed)),
        "tone_amplitude": amplitude, "submitted_packets": submitted, "target": status,
        "baseline": baseline.report(), "after_clear": result.report(), "drain_before_silence_ms": 300,
        "closed_after_drop": closed_after_drop}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostic_tone_rebases_after_missing_a_whole_packet_interval() {
        let start = Instant::now();
        let interval = TONE_PACKET_INTERVAL;
        assert_eq!(next_tone_deadline(start, start), start + interval);
        assert_eq!(
            next_tone_deadline(start, start + Duration::from_millis(6)),
            start + interval
        );
        let late = start + Duration::from_millis(85);
        let rebased = next_tone_deadline(start, late);
        assert_eq!(rebased, late + interval);
        assert_eq!(next_tone_deadline(rebased, rebased), late + 2 * interval);
    }

    #[test]
    fn silence_requires_capture_and_rejects_tones_and_impulses() {
        let mut measurement = Measurement::default();
        assert!(!measurement.quiet(), "missing callbacks are not silence");
        for _ in 0..24_000 {
            measurement.sample(0.0);
        }
        assert!(measurement.quiet());
        measurement.sample(0.01);
        assert!(
            !measurement.quiet(),
            "short residual audio must not average away"
        );
        let mut tone = Measurement::default();
        for index in 0..48_000 {
            tone.sample((index as f64 * std::f64::consts::TAU * 997.0 / 48_000.0).sin() * 0.1);
        }
        assert!((tone.amplitude() - 0.1).abs() < 0.00001);
        assert!(!tone.quiet());
        let mut background = Measurement::default();
        for _ in 0..24_000 {
            background.sample(0.002);
        }
        assert!(
            !background.quiet(),
            "persistent background exceeds the RMS limit"
        );
        background.sample(f64::NAN);
        assert!(
            !background.quiet(),
            "invalid samples cannot establish silence"
        );
        assert!(!std::mem::take(&mut tone).quiet());
        assert_eq!(
            tone.frames, 0,
            "each measurement window starts independently"
        );
    }
}

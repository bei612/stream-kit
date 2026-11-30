use std::time::{Duration, Instant};

pub const FRAME_SAMPLES: usize = 960 * 2;
const MAX_FRAMES: usize = 3;
pub(crate) const MAX_AGE: Duration = Duration::from_millis(60);

struct Frame {
    queued: Instant,
    samples: [f32; FRAME_SAMPLES],
    offset: usize,
}

/// Callback-owned consumption of a bounded stereo PCM queue. Each input is
/// timestamped so a stopped device cannot replay old microphone after recovery.
pub(crate) struct PcmQueue {
    frames: [Frame; MAX_FRAMES],
    head: usize,
    len: usize,
}
impl Default for PcmQueue {
    fn default() -> Self {
        Self {
            frames: std::array::from_fn(|_| Frame {
                queued: Instant::now(),
                samples: [0.0; FRAME_SAMPLES],
                offset: 0,
            }),
            head: 0,
            len: 0,
        }
    }
}
impl PcmQueue {
    pub fn push(&mut self, samples: &[f32], captured: Instant, now: Instant) -> Option<bool> {
        if now
            .checked_duration_since(captured)
            .is_none_or(|age| age >= MAX_AGE)
        {
            return None;
        }
        if samples.len() != FRAME_SAMPLES || samples.iter().any(|sample| !sample.is_finite()) {
            return None;
        }
        let dropped = self.len == MAX_FRAMES;
        if dropped {
            self.pop();
        }
        let frame = &mut self.frames[(self.head + self.len) % MAX_FRAMES];
        frame.samples.copy_from_slice(samples);
        frame.queued = captured;
        frame.offset = 0;
        self.len += 1;
        Some(dropped)
    }
    fn pop(&mut self) {
        self.head = (self.head + 1) % MAX_FRAMES;
        self.len -= 1;
    }
    pub fn clear(&mut self) {
        self.len = 0;
    }
    pub fn stereo(&mut self, now: Instant) -> ([f32; 2], u64) {
        let before = self.len;
        while self.len > 0 {
            let frame = &self.frames[self.head];
            if now.saturating_duration_since(frame.queued) < MAX_AGE {
                break;
            }
            self.pop();
        }
        let expired = (before - self.len) as u64;
        if self.len == 0 {
            return ([0.0; 2], expired);
        }
        let frame = &mut self.frames[self.head];
        let pair = [
            frame.samples[frame.offset].clamp(-1.0, 1.0),
            frame.samples[frame.offset + 1].clamp(-1.0, 1.0),
        ];
        frame.offset += 2;
        if frame.offset == FRAME_SAMPLES {
            self.pop();
        }
        (pair, expired)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_queue_prefers_recent_audio_and_expires_it() {
        let mut queue = PcmQueue::default();
        let now = Instant::now();
        for i in 0..10 {
            assert!(
                queue
                    .push(&[i as f32 / 10.0; FRAME_SAMPLES], now, now)
                    .is_some()
            );
        }
        assert_eq!(queue.len, 3);
        assert_eq!(queue.stereo(now), ([0.7, 0.7], 0));
        assert_eq!(queue.stereo(now + MAX_AGE), ([0.0, 0.0], 3));
    }
    #[test]
    fn revoke_clears_partial_callback_frame() {
        let mut queue = PcmQueue::default();
        let now = Instant::now();
        queue.push(&[0.5; FRAME_SAMPLES], now, now);
        assert_eq!(queue.stereo(now), ([0.5, 0.5], 0));
        queue.clear();
        assert_eq!(queue.stereo(now), ([0.0, 0.0], 0));
    }

    #[test]
    fn a_completed_packet_releases_capacity_at_the_callback_boundary() {
        let mut queue = PcmQueue::default();
        let now = Instant::now();
        for value in [0.25, 0.5, 0.75] {
            assert_eq!(queue.push(&[value; FRAME_SAMPLES], now, now), Some(false));
        }
        for _ in 0..FRAME_SAMPLES / 2 {
            assert_eq!(queue.stereo(now), ([0.25; 2], 0));
        }
        assert_eq!(queue.push(&[1.0; FRAME_SAMPLES], now, now), Some(false));
        assert_eq!(queue.stereo(now), ([0.5; 2], 0));
    }
    #[test]
    fn malformed_or_nonfinite_pcm_never_reaches_device() {
        let mut queue = PcmQueue::default();
        let now = Instant::now();
        assert!(queue.push(&[1.0], now, now).is_none());
        assert!(queue.push(&[f32::NAN; FRAME_SAMPLES], now, now).is_none());
        assert_eq!(queue.stereo(now), ([0.0, 0.0], 0));
    }

    #[test]
    fn transport_and_dispatch_time_do_not_refresh_source_lifetime() {
        let generation = crate::wire::Generation {
            target: 1,
            controller: 2,
        };
        let mut bytes = [0; crate::wire::FRAME_BYTES];
        crate::wire::encode(generation, 1, 1000, &[0.5; FRAME_SAMPLES], &mut bytes).unwrap();
        let mut receiver = crate::wire::Receiver::new(generation).unwrap();
        let mut samples = [0.; FRAME_SAMPLES];
        let received = Instant::now();
        let age = receiver.decode(&bytes, 1050, &mut samples).unwrap();
        let captured = received.checked_sub(Duration::from_millis(age)).unwrap();
        let dispatched = received + Duration::from_millis(5);
        let mut queue = PcmQueue::default();
        assert_eq!(queue.push(&samples, captured, dispatched), Some(false));
        assert_eq!(queue.stereo(dispatched), ([0.5, 0.5], 0));
        assert_eq!(
            queue.stereo(received + Duration::from_millis(10)),
            ([0.0, 0.0], 1)
        );
        assert_eq!(
            queue.push(&samples, captured, received + Duration::from_millis(10)),
            None
        );
    }

    #[test]
    fn stale_or_future_frames_do_not_evict_valid_audio() {
        let mut queue = PcmQueue::default();
        let now = Instant::now();
        for _ in 0..MAX_FRAMES {
            queue.push(&[0.5; FRAME_SAMPLES], now, now).unwrap();
        }
        for captured in [
            now.checked_sub(MAX_AGE).unwrap(),
            now + Duration::from_millis(1),
        ] {
            assert_eq!(queue.push(&[0.9; FRAME_SAMPLES], captured, now), None);
            assert_eq!(queue.len, MAX_FRAMES);
        }
        assert_eq!(queue.stereo(now), ([0.5, 0.5], 0));
    }
}

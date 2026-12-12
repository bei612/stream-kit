//! Per-viewer selection, one bounded asynchronous decode path per source.
//! The original bitstream never waits for a decoder, encoder or slow subscriber.
mod policy;
use super::codec::Transcoder;
use crate::config::AdaptiveConfig;
use moonlight_common::stream::{
    proto::video::frame::OwnedVideoFrame as Frame,
    video::{FrameType, VideoFormat, VideoSetup},
};
use policy::{Policy, Report, rate};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU8, Ordering},
        mpsc::{self, SyncSender},
    },
    time::Duration,
};
use tokio::{sync::broadcast, time::Instant};

const IDLE: Duration = Duration::from_secs(15);
static ENCODERS: AtomicU8 = AtomicU8::new(0);
struct Permit;
impl Permit {
    fn acquire(limit: u8) -> Option<Self> {
        ENCODERS
            .try_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n < limit).then_some(n + 1)
            })
            .ok()
            .map(|_| Self)
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        ENCODERS.fetch_sub(1, Ordering::AcqRel);
    }
}

struct Output {
    frames: broadcast::Sender<Frame>,
    force: AtomicBool,
}
struct Worker {
    thread: std::thread::JoinHandle<()>,
    input: SyncSender<Frame>,
    need_key: bool,
    ready: Arc<AtomicBool>,
    outputs: Arc<[Output; 3]>,
}
#[derive(Default, Clone)]
pub(crate) struct Hub(Arc<Mutex<Option<Worker>>>);

impl Hub {
    /// A full queue drops the entire dependent chain. The next IDR
    /// resynchronizes the decoder without reallocating hardware sessions.
    pub fn feed(&self, frame: &Frame) -> bool {
        let mut worker = self.0.lock().expect("rendition worker");
        let Some(w) = worker.as_mut() else {
            return false;
        };
        if w.thread.is_finished() {
            *worker = None;
            return false;
        }
        if !w.ready.load(Ordering::Acquire) {
            return false;
        }
        if w.need_key && frame.as_ref().parsed_frame_type != FrameType::Idr {
            return false;
        }
        match w.input.try_send(frame.clone()) {
            Ok(()) => {
                w.need_key = false;
                false
            }
            Err(mpsc::TrySendError::Disconnected(_)) => {
                *worker = None;
                false
            }
            Err(mpsc::TrySendError::Full(_)) => {
                w.need_key = true;
                true
            }
        }
    }
    fn subscribe(
        &self,
        tier: u8,
        base: u32,
        fps: u32,
        limit: u8,
    ) -> Option<broadcast::Receiver<Frame>> {
        let mut worker = self.0.lock().expect("rendition worker");
        if worker.is_none() {
            let outputs = Arc::new(std::array::from_fn(|_| Output {
                frames: broadcast::channel(3).0,
                force: AtomicBool::new(true),
            }));
            let (input, rx) = mpsc::sync_channel(3);
            let sinks = outputs.clone();
            let ready = Arc::new(AtomicBool::new(false));
            let initialized = ready.clone();
            let result = std::thread::Builder::new()
                .name("stream-rendition".into())
                .spawn(move || {
                    if let Err(error) = run(rx, sinks, base, fps, limit, initialized) {
                        tracing::warn!(%error,"adaptive video unavailable");
                    }
                });
            let thread = match result {
                Ok(thread) => thread,
                Err(error) => {
                    tracing::warn!(%error,"cannot start rendition worker");
                    return None;
                }
            };
            *worker = Some(Worker {
                thread,
                input,
                outputs,
                ready,
                need_key: false,
            });
        }
        let output = &worker.as_ref()?.outputs[tier as usize - 1];
        let rx = output.frames.subscribe();
        output.force.store(true, Ordering::Release);
        Some(rx)
    }
    fn idr(&self, tier: u8) {
        if let Some(w) = self.0.lock().expect("rendition worker").as_ref() {
            w.outputs[tier as usize - 1]
                .force
                .store(true, Ordering::Release);
        }
    }
}

#[derive(Default)]
struct Lane {
    permit: Option<Permit>,
    last_used: Option<Instant>,
    next_frame: Option<Duration>,
    last_idr: Option<Instant>,
}
impl Lane {
    fn due(&mut self, pts: Duration, hz: u32, force: bool) -> bool {
        let step = Duration::from_secs_f64(1. / hz as f64);
        let due = self.next_frame.unwrap_or(pts);
        if !force && pts + Duration::from_millis(2) < due {
            return false;
        }
        self.next_frame = Some(if force || pts >= due + step {
            pts + step
        } else {
            due + step
        });
        true
    }
}
fn run(
    input: mpsc::Receiver<Frame>,
    outputs: Arc<[Output; 3]>,
    base: u32,
    fps: u32,
    limit: u8,
    ready: Arc<AtomicBool>,
) -> anyhow::Result<()> {
    let mut lanes: [Lane; 3] = Default::default();
    let mut codec = Transcoder::new()?;
    ready.store(true, Ordering::Release);
    let mut started = false;
    let mut last_active = Instant::now();
    loop {
        let frame = match input.recv_timeout(Duration::from_millis(250)) {
            Ok(frame) => Some(frame),
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => None,
        };
        let now = Instant::now();
        for (i, lane) in lanes.iter_mut().enumerate() {
            if outputs[i].frames.receiver_count() == 0
                && lane.last_used.is_some_and(|t| now - t >= IDLE)
            {
                codec.release(i as u8 + 1);
                *lane = Lane::default();
            }
        }
        if outputs.iter().all(|o| o.frames.receiver_count() == 0) {
            if now - last_active >= IDLE {
                break;
            }
            started = false;
            continue;
        }
        last_active = now;
        let Some(frame) = frame else { continue };
        let key = frame.as_ref().parsed_frame_type == FrameType::Idr;
        if !started && !key {
            continue;
        }
        started = true;
        if !codec.decode(frame.raw())? {
            continue;
        }
        let timestamp = frame.metadata().timestamp;
        for (i, lane) in lanes.iter_mut().enumerate() {
            let sink = &outputs[i];
            if sink.frames.receiver_count() == 0 {
                continue;
            }
            let tier = i as u8 + 1;
            if lane.permit.is_none() {
                lane.permit = Permit::acquire(limit);
                if lane.permit.is_none() {
                    continue;
                }
            }
            lane.last_used = Some(now);
            let hz = fps.clamp(1, [30, 30, 24][i]);
            let force = lane.next_frame.is_none()
                || key
                || (sink.force.load(Ordering::Acquire)
                    && lane
                        .last_idr
                        .is_none_or(|t| now - t >= Duration::from_millis(250)));
            if !lane.due(timestamp, hz, force) {
                continue;
            }
            if force {
                sink.force.store(false, Ordering::Release);
                lane.last_idr = Some(now)
            }
            let encoded = codec.encode(tier, rate(base, tier), [1080, 900, 720][i], hz, force)?;

            let _ = sink.frames.send(frame.h264_rendition(encoded.into()));
        }
    }
    Ok(())
}

pub(crate) struct Viewer {
    hub: Hub,
    cfg: AdaptiveConfig,
    policy: Policy,
    base: u32,
    fps: u32,
    active: u8,
    requested: u8,
    pending: Option<broadcast::Receiver<Frame>>,
    receiver: Option<broadcast::Receiver<Frame>>,
    waiting: bool,
    last_pts: Option<Duration>,
    last_request: Instant,
    key_retry: bool,
    sample: Instant,
    frames: u32,
    previous_bytes: u64,
    peer_id: String,
}
impl Viewer {
    pub fn new(
        hub: Hub,
        mut cfg: AdaptiveConfig,
        setup: VideoSetup,
        base: u32,
        peer_id: String,
    ) -> Self {
        cfg.enabled &= matches!(setup.format, VideoFormat::H264) && base > 0;
        Self {
            hub,
            cfg,
            policy: Policy::new(cfg),
            base,
            fps: setup.redraw_rate,
            active: 0,
            requested: 0,
            pending: None,
            receiver: None,
            waiting: false,
            last_pts: None,
            last_request: Instant::now(),
            key_retry: false,
            sample: Instant::now(),
            frames: 0,
            previous_bytes: 0,
            peer_id,
        }
    }
    pub fn pause(&mut self) {
        self.policy.pause(Instant::now())
    }
    pub fn feedback(&mut self, bytes: &[u8], payload_bytes: u64) -> bool {
        let now = Instant::now();
        if !self.cfg.enabled || now - self.sample < Duration::from_millis(750) {
            return false;
        }
        let Some(report) = Report::parse(bytes) else {
            return false;
        };
        let secs = (now - self.sample).as_secs_f64();
        self.sample = now;
        let fps = std::mem::take(&mut self.frames) as f64 / secs;
        let sent = payload_bytes.saturating_sub(self.previous_bytes) as f64 * 0.008 / secs;
        self.previous_bytes = payload_bytes;
        let Some(tier) = self.policy.observe(now, report, fps, sent, self.base) else {
            return false;
        };
        tracing::info!(tier, fps, sent, peer_id=%self.peer_id, ?report, "viewer requested rendition change");
        self.requested = tier;
        self.key_retry = tier > 0;
        self.last_request = now;
        if tier > 0 {
            self.pending = self
                .hub
                .subscribe(tier, self.base, self.fps, self.cfg.max_encoders);
            if self.pending.is_none() {
                self.fallback()
            }
        }
        true
    }
    pub fn fallback(&mut self) {
        self.pending = None;
        self.receiver = None;
        self.requested = 0;
        self.policy.reset(Instant::now());
        self.waiting = false;
    }
    pub fn retry_key(&mut self) -> bool {
        if self.key_retry
            && (self.waiting || self.pending.is_some())
            && Instant::now() - self.last_request >= Duration::from_millis(300)
        {
            self.key_retry = false;
            self.request_idr();
            return true;
        }
        false
    }
    pub fn needs_fallback(&self) -> bool {
        (self.receiver.is_some() || self.pending.is_some())
            && Instant::now() - self.last_request > Duration::from_millis(1200)
    }
    pub fn request_idr(&self) {
        if self.requested != 0 {
            self.hub.idr(self.requested)
        }
    }
    pub async fn next(&mut self) -> Option<Frame> {
        async fn recv(
            rx: &mut Option<broadcast::Receiver<Frame>>,
        ) -> Result<Frame, broadcast::error::RecvError> {
            match rx {
                Some(rx) => rx.recv().await,
                None => std::future::pending().await,
            }
        }
        // Keep forwarding the current lane until the hardware has produced a real IDR.
        // If its timestamp already went out, force a fresh IDR before switching.
        let result = loop {
            tokio::select! {
                frame = recv(&mut self.receiver) => break frame,
                candidate = recv(&mut self.pending) => match candidate {
                    Ok(frame) if frame.as_ref().parsed_frame_type == FrameType::Idr => {
                        self.receiver = self.pending.take();
                        self.active = self.requested;
                        self.waiting = true;
                        if self.last_pts.is_some_and(|pts| pts >= frame.metadata().timestamp) {
                            self.request_idr();
                            continue;
                        }
                        break Ok(frame);
                    }
                    Ok(_) => continue,
                    Err(broadcast::error::RecvError::Lagged(_)) => self.request_idr(),
                    Err(err) => break Err(err),
                }
            }
        };
        match result {
            Ok(frame) => Some(frame),
            Err(broadcast::error::RecvError::Lagged(_)) => {
                self.waiting = true;
                self.request_idr();
                None
            }
            Err(broadcast::error::RecvError::Closed) => {
                self.fallback();
                None
            }
        }
    }
    pub fn select(&mut self, frame: &Frame, original: bool) -> bool {
        if !self.cfg.enabled {
            return original;
        }
        let pts = frame.metadata().timestamp;
        if self.last_pts.is_some_and(|p| p >= pts) {
            return false;
        }
        if original {
            if self.active != 0 {
                if self.requested != 0 || frame.as_ref().parsed_frame_type != FrameType::Idr {
                    return false;
                }
                self.active = 0;
                tracing::info!(peer_id=%self.peer_id,tier=0,"viewer rendition active");
                self.receiver = None;
                self.waiting = false;
            }
        } else {
            if self.waiting && frame.as_ref().parsed_frame_type != FrameType::Idr {
                return false;
            }

            if self.waiting {
                tracing::info!(peer_id=%self.peer_id,tier=self.active,"viewer rendition active");
            }
            self.waiting = false;
            if self.pending.is_none() && self.requested != 0 {
                self.last_request = Instant::now();
            }
        }
        self.last_pts = Some(pts);
        self.frames += 1;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fractional_cadence_does_not_drop_to_fifteen_fps() {
        let mut lane = Lane::default();
        let frames = (0..300)
            .filter(|i| lane.due(Duration::from_secs_f64(*i as f64 / 30.), 24, false))
            .count();
        assert_eq!(frames, 240);
    }

    #[test]
    fn bounded_hardware_permits_return_on_release() {
        let grant = Permit::acquire(1).expect("first encoder");
        assert!(Permit::acquire(1).is_none());
        drop(grant);
        assert!(Permit::acquire(1).is_some());
    }

    #[test]
    fn reject_unbounded_or_invalid_configuration() {
        let mut config = crate::config::Config::default();
        config.webrtc.adaptive.max_encoders = 4;
        assert!(config.validate().is_err());
        config.webrtc.adaptive.max_encoders = 1;
        config.webrtc.adaptive.max_tier = 0;
        assert!(config.validate().is_err());
    }
}

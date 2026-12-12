use crate::config::AdaptiveConfig;
use serde::Deserialize;
use std::{collections::VecDeque, time::Duration};
use tokio::time::Instant;

#[derive(Clone, Copy, Debug, Deserialize)]
pub(super) struct Report {
    v: u8,
    loss_pct: f64,
    jitter_ms: f64,
    rtt_ms: f64,
    kbps: f64,
    available_kbps: f64,
    presented_fps: f64,
    received_fps: f64,
    decoded_fps: f64,
    target_fps: f64,
    freeze_ms: f64,
    recovering: bool,
}

impl Report {
    pub(super) fn parse(bytes: &[u8]) -> Option<Self> {
        if bytes.len() > 512 {
            return None;
        }
        let r: Self = serde_json::from_slice(bytes).ok()?;
        (r.v == 1
            && (-1.0..=100.0).contains(&r.loss_pct)
            && (1.0..=500.0).contains(&r.target_fps)
            && [
                r.jitter_ms,
                r.rtt_ms,
                r.kbps,
                r.available_kbps,
                r.presented_fps,
                r.received_fps,
                r.decoded_fps,
                r.freeze_ms,
            ]
            .iter()
            .all(|v| *v >= -1. && v.is_finite()))
        .then_some(r)
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Health {
    Severe,
    Impaired,
    Good,
    Neutral,
}

pub(super) struct Policy {
    cfg: AdaptiveConfig,
    level: u8,
    samples: VecDeque<(Instant, Health)>,
    stable: Option<Instant>,
    stable_rates: VecDeque<f64>,
    after: Instant,
    last_upgrade: Option<Instant>,
    upgrade_delay: u64,
}

pub(super) fn rate(base: u32, level: u8) -> u32 {
    ((base as u64 * [100, 75, 50, 30][level as usize]) / 100).max(1) as u32
}

impl Policy {
    pub(super) fn new(cfg: AdaptiveConfig) -> Self {
        Self {
            cfg,
            level: 0,
            samples: VecDeque::new(),
            stable: None,
            stable_rates: VecDeque::new(),
            after: Instant::now() + Duration::from_secs(10),
            last_upgrade: None,
            upgrade_delay: 30,
        }
    }
    pub(super) fn pause(&mut self, now: Instant) {
        self.samples.clear();
        self.stable = None;
        self.stable_rates.clear();
        self.after = now + Duration::from_secs(10);
    }
    pub(super) fn reset(&mut self, now: Instant) {
        self.pause(now);
        self.level = 0;
    }
    // Use actual source cadence and output bytes. A static scene and a
    // decoder falling behind a healthy receiver are not network congestion.
    pub(super) fn observe(
        &mut self,
        now: Instant,
        r: Report,
        fps: f64,
        sent: f64,
        base: u32,
    ) -> Option<u8> {
        if !self.cfg.enabled {
            return None;
        }
        if let Some((previous, _)) = self.samples.back() {
            let gap = now.duration_since(*previous);
            if gap < Duration::from_millis(750) {
                return None;
            }
            if gap > Duration::from_millis(1750) {
                self.pause(now);
            }
        }
        if r.recovering
            || now < self.after
            || fps < 5.
            || sent <= 0.
            || r.presented_fps < 0.
            || r.received_fps < 0.
        {
            self.stable = None;
            self.stable_rates.clear();
            self.samples.clear();
            return None;
        }
        let expected = fps.min(r.target_fps);
        let ratio = r.presented_fps / expected;
        let delivery = r.received_fps / expected;
        let capacity = if r.available_kbps > 0. {
            r.available_kbps
        } else {
            r.kbps
        };
        let impaired = |loss, jitter, rtt, bw, limit, stall_ms| {
            let network = [
                r.loss_pct >= loss,
                r.jitter_ms >= jitter,
                r.rtt_ms >= rtt,
                capacity >= 0. && capacity < sent * bw,
            ]
            .into_iter()
            .filter(|v| *v)
            .count();
            let stalled = r.freeze_ms >= stall_ms
                && (r.loss_pct >= loss || r.jitter_ms >= jitter || r.rtt_ms >= rtt);
            let playback = ratio < limit || stalled;
            let decoder_bound =
                delivery >= 0.95 && r.decoded_fps >= 0. && r.decoded_fps < expected * 0.8;
            network >= 1
                && playback
                && !decoder_bound
                && (stalled || delivery < 0.95 || network >= 2)
        };
        let state = if impaired(8., 80., 250., 0.55, 0.5, 500.) {
            Health::Severe
        } else if impaired(3., 35., 120., 0.8, 0.8, 250.) {
            Health::Impaired
        } else if (0.0..1.0).contains(&r.loss_pct)
            && (0.0..20.0).contains(&r.jitter_ms)
            && (0.0..80.0).contains(&r.rtt_ms)
            && ratio >= 0.95
            && (0.0..250.).contains(&r.freeze_ms)
        {
            Health::Good
        } else {
            Health::Neutral
        };
        self.samples.push_back((now, state));
        self.samples
            .retain(|(t, _)| now.duration_since(*t) <= Duration::from_secs(10));
        let sustained = |severe: bool, seconds: u64| {
            self.samples
                .iter()
                .rev()
                .take_while(|(_, s)| *s == Health::Severe || (!severe && *s == Health::Impaired))
                .last()
                .is_some_and(|(t, _)| now.duration_since(*t) >= Duration::from_secs(seconds))
        };
        if state != Health::Good {
            self.stable = None;
            self.stable_rates.clear();
        }
        let down = sustained(true, if self.cfg.conservative { 3 } else { 2 })
            || sustained(false, if self.cfg.conservative { 6 } else { 4 });
        if down && self.level < self.cfg.max_tier {
            self.level += 1;
            self.upgrade_delay = if self
                .last_upgrade
                .is_some_and(|t| now.duration_since(t) < Duration::from_secs(30))
            {
                60
            } else {
                30
            };
            self.after = now + Duration::from_secs(15);
        } else if state == Health::Good && self.level > 0 {
            let since = *self.stable.get_or_insert(now);
            // A static scene can be application-limited by two orders of
            // magnitude. Estimate the next lane from ten seconds of delivered
            // RTP payload, scaled by the configured step and capped at its
            // target. Never treat missing bandwidth as measured headroom.
            self.stable_rates.push_back(sent.max(r.kbps));
            if self.stable_rates.len() > 10 {
                self.stable_rates.pop_front();
            }
            let current = self.stable_rates.iter().sum::<f64>() / self.stable_rates.len() as f64;
            let next = rate(base, self.level - 1) as f64;
            let demand = next.min(current * next / rate(base, self.level) as f64);
            let sufficient = r.available_kbps >= demand * 1.25;
            // Without bandwidth probing the inbound estimate can simply
            // track delivered bytes. Break that deadlock only after a longer
            // clean interval. A real deficit still blocks the probe.
            let stable_for = now.duration_since(since).as_secs();
            let trial = stable_for >= self.upgrade_delay.max(45)
                && r.available_kbps >= current * 0.90
                && r.rtt_ms < 40.
                && r.jitter_ms < 10.
                && r.loss_pct < 0.5
                && r.received_fps >= expected * 0.95;
            if stable_for < self.upgrade_delay || (!sufficient && r.available_kbps > 0. && !trial) {
                return None;
            }
            self.level -= 1;
            self.last_upgrade = Some(now);
            self.upgrade_delay = 30;
        } else {
            return None;
        }
        self.samples.clear();
        self.stable = None;
        self.stable_rates.clear();
        Some(self.level)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Report {
        Report {
            v: 1,
            loss_pct: 0.,
            jitter_ms: 5.,
            rtt_ms: 22.,
            kbps: 7000.,
            available_kbps: 12000.,
            presented_fps: 30.,
            received_fps: 30.,
            decoded_fps: 30.,
            target_fps: 30.,
            freeze_ms: 0.,
            recovering: false,
        }
    }

    #[test]
    fn only_sustained_network_and_playback_damage_affects_this_viewer() {
        let cfg = AdaptiveConfig {
            enabled: true,
            ..Default::default()
        };
        let mut weak = Policy::new(cfg);
        let mut healthy = Policy::new(cfg);
        let now = Instant::now() + Duration::from_secs(11);
        let damaged = Report {
            loss_pct: 5.,
            presented_fps: 19.,
            received_fps: 19.,
            decoded_fps: 19.,
            ..sample()
        };
        for i in 0..=6 {
            let t = now + Duration::from_secs(i);
            assert_eq!(
                weak.observe(t, damaged, 30., 7000., 7000),
                (i == 6).then_some(1)
            );
            assert_eq!(
                healthy.observe(
                    t,
                    Report {
                        loss_pct: 6.,
                        ..sample()
                    },
                    30.,
                    7000.,
                    7000
                ),
                None
            );
        }
        for i in 7..=51 {
            let t = now + Duration::from_secs(i);
            assert_eq!(
                weak.observe(t, sample(), 30., 5150., 7000),
                (i == 51).then_some(0)
            );
        }
        for i in 52..=58 {
            let t = now + Duration::from_secs(i);
            assert_eq!(
                weak.observe(t, damaged, 30., 7000., 7000),
                (i == 58).then_some(1)
            );
        }
        assert_eq!(weak.upgrade_delay, 60);
    }

    #[test]
    fn missing_reports_static_content_and_short_bursts_do_not_trigger_adaptation() {
        let mut policy = Policy::new(AdaptiveConfig {
            enabled: true,
            ..Default::default()
        });
        let now = Instant::now() + Duration::from_secs(11);
        for i in 0..45 {
            let bad = Report {
                jitter_ms: 90.,
                received_fps: 5.,
                decoded_fps: 5.,
                presented_fps: 5.,
                ..sample()
            };
            let r = if i < 15 || i % 4 != 0 { bad } else { sample() };
            assert_eq!(
                policy.observe(
                    now + Duration::from_secs(i),
                    r,
                    if i < 15 { 5. } else { 30. },
                    7000.,
                    7000
                ),
                None
            );
        }
        assert!(Report::parse(&[0; 513]).is_none());
        assert!(Report::parse(b"{}").is_none());
    }
    #[test]
    fn static_scene_recovers_only_with_measured_headroom_after_stable_interval() {
        let start = Instant::now() + Duration::from_secs(11);
        for (available, expected) in [(74., None), (128., Some(1)), (0., Some(1))] {
            let mut p = Policy::new(AdaptiveConfig {
                enabled: true,
                ..Default::default()
            });
            p.level = 2;
            let r = Report {
                kbps: 40.,
                available_kbps: available,
                ..sample()
            };
            for i in 0..=30 {
                let decision = p.observe(start + Duration::from_secs(i), r, 30., 40., 10000);
                assert_eq!(decision, if i == 30 { expected } else { None });
            }
        }
    }

    #[test]
    fn application_limited_estimate_allows_only_a_delayed_one_step_trial() {
        let start = Instant::now() + Duration::from_secs(11);
        for (available, rtt, dwell, upgrade) in [
            (706., 1., 30, Some(45)),
            (706., 1., 60, Some(60)),
            (500., 1., 30, None),
            (706., 55., 30, None),
        ] {
            let mut p = Policy::new(AdaptiveConfig {
                enabled: true,
                ..Default::default()
            });
            p.level = 2;
            p.upgrade_delay = dwell;
            let r = Report {
                kbps: 738.,
                available_kbps: available,
                rtt_ms: rtt,
                ..sample()
            };
            for i in 0..=65 {
                assert_eq!(
                    p.observe(start + Duration::from_secs(i), r, 30., 738., 10000),
                    (Some(i) == upgrade).then_some(1)
                );
            }
        }
    }

    #[test]
    fn a_single_quiet_second_does_not_justify_an_upgrade() {
        let mut p = Policy::new(AdaptiveConfig {
            enabled: true,
            ..Default::default()
        });
        p.level = 2;
        let start = Instant::now() + Duration::from_secs(11);
        for i in 0..=30 {
            let kbps = if i == 30 { 40. } else { 4900. };
            let r = Report {
                kbps,
                available_kbps: 5000.,
                ..sample()
            };
            assert_eq!(
                p.observe(start + Duration::from_secs(i), r, 30., kbps, 10000),
                None
            );
        }
    }

    #[test]
    fn catch_up_frames_do_not_mask_sustained_stalls_or_penalize_local_only_stalls() {
        let start = Instant::now() + Duration::from_secs(11);
        for (rtt, freeze, expected) in [
            (302., 600., Some(3)),
            (140., 300., Some(6)),
            (302., 120., None),
            (15., 600., None),
        ] {
            let mut p = Policy::new(AdaptiveConfig {
                enabled: true,
                ..Default::default()
            });
            let report = Report {
                freeze_ms: freeze,
                rtt_ms: rtt,
                available_kbps: 30.,
                ..sample()
            };
            for i in 0..10 {
                assert_eq!(
                    p.observe(start + Duration::from_secs(i), report, 30., 7000., 10000),
                    (Some(i) == expected).then_some(1)
                );
            }
        }
    }

    #[test]
    fn severe_downgrade_stops_at_the_admin_limit() {
        let mut p = Policy::new(AdaptiveConfig {
            enabled: true,
            max_tier: 1,
            ..Default::default()
        });
        let start = Instant::now() + Duration::from_secs(11);
        let r = Report {
            loss_pct: 12.,
            received_fps: 8.,
            presented_fps: 8.,
            ..sample()
        };
        for i in 0..60 {
            assert_eq!(
                p.observe(start + Duration::from_secs(i), r, 30., 7000., 7000),
                (i == 3).then_some(1)
            );
        }
    }
}

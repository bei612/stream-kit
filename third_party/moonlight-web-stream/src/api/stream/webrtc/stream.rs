use std::{
    fmt::Debug,
    future::pending,
    sync::{Arc, atomic::Ordering},
    time::Duration,
};

use bytes::Bytes;

use moonlight_common::stream::{
    audio::AudioFrame,
    proto::{
        audio::AudioStreamEvent,
        control::{ControlStreamEvent, packet::ControlPacket},
        video::VideoStreamEvent,
    },
    tokio::MoonlightStreamEvent,
};
use tokio::{select, sync::mpsc, time::Instant};
use tracing::{debug, info, warn};
use webrtc::{
    data_channel::{DataChannel, DataChannelEvent},
    media_stream::track_remote::TrackRemote,
    peer_connection::RTCPeerConnectionState,
};

use crate::{
    api::stream::webrtc::{
        WebRtcHandler,
        audio::AudioChannel,
        control::{ControlChannel, ControlChannelClose},
        microphone::MicChannel,
        video::{VideoChannel, VideoChannelEvent},
    },
    app::AppError,
    app::control_state::{ViewingAuthority, ViewingDenial},
    app::media::{MediaSessionKey, MediaSessionRegistry},
    app::upstream::UpstreamPeer,
};

pub enum StreamEnd {
    Requested,
    ResourceLimit,
    UpstreamEnded,
    PeerFailed,
    PeerClosed,
    ViewingDenied(ViewingDenial),
    HostTerminated,
    ControlClosed(ControlChannelClose),
}

impl StreamEnd {
    pub fn diagnostic(&self) -> (&'static str, Option<&dyn Debug>) {
        match self {
            Self::Requested => ("requested", None),
            Self::ResourceLimit => ("peer_resource_limit", None),
            Self::UpstreamEnded => ("upstream_ended", None),
            Self::PeerFailed => ("peer_failed", None),
            Self::PeerClosed => ("peer_closed", None),
            Self::ViewingDenied(reason) => ("viewing_denied", Some(reason)),
            Self::HostTerminated => ("host_terminated", None),
            Self::ControlClosed(reason) => ("control_channel_closed", Some(reason)),
        }
    }
}

pub async fn webrtc_loop(
    mut stream: UpstreamPeer,
    mut audio_channel: AudioChannel,
    mut video_channel: VideoChannel,
    mut control_channel: ControlChannel,
    mut mic_channel: Option<MicChannel>,
    mut on_data_channel: mpsc::Receiver<Arc<dyn DataChannel>>,
    mut on_track: mpsc::Receiver<Arc<dyn TrackRemote>>,
    handler: &WebRtcHandler,
    media_registry: MediaSessionRegistry,
    media_key: MediaSessionKey,
    media_peer_id: String,
    upstream_kbps: u32,
    adaptation: crate::config::AdaptiveConfig,
) -> Result<StreamEnd, AppError> {
    info!("started main webrtc loop");

    let mut viewer = crate::app::adaptive::Viewer::new(
        stream.renditions(),
        adaptation,
        stream.video_setup(),
        upstream_kbps,
        media_peer_id.clone(),
    );
    let mut peer_was_disconnected = true;
    let mut video_recovery: Option<Arc<dyn DataChannel>> = None;
    let mut video_recovery_opened = false;
    let mut last_video_recovery: Option<Instant> = None;
    let mut viewing_authority = ViewingAuthority::Active;
    let mut lease_check = tokio::time::interval(Duration::from_millis(250));
    loop {
        if handler.stop_requested.load(Ordering::Acquire) {
            if handler.recovering.load(Ordering::Acquire) {
                stream.keep_warm().await;
            }
            return Ok(StreamEnd::Requested);
        }
        if handler.resource_failed.load(Ordering::Acquire) {
            return Ok(StreamEnd::ResourceLimit);
        }
        if !stream.is_alive() {
            return Ok(StreamEnd::UpstreamEnded);
        }

        let peer_state = { *handler.peer_state.lock().expect("lock peer state") };

        match peer_state {
            RTCPeerConnectionState::Connected => {
                if peer_was_disconnected {
                    // request idr after connecting
                    debug!("requesting idr after webrtc peers connected");
                    if let Err(err) = stream.send_raw(ControlPacket::RequestIdr).await {
                        warn!(error = %err, "failed to request initial idr");
                    }
                }
                peer_was_disconnected = false;
            }
            RTCPeerConnectionState::Failed => return Ok(StreamEnd::PeerFailed),
            RTCPeerConnectionState::Closed => return Ok(StreamEnd::PeerClosed),
            _ => {
                if !peer_was_disconnected {
                    viewer.pause();
                }
                peer_was_disconnected = true;
            }
        }

        select! {
            _ = handler.shutdown.notified() => continue,
            _ = lease_check.tick() => {
                if viewer.retry_key() {stream.send_raw(ControlPacket::RequestIdr).await?;}
                if viewer.needs_fallback() {
                    tracing::warn!(peer_id=%media_peer_id,"no rendition received, restoring original video");
                    viewer.fallback();
                    stream.send_raw(ControlPacket::RequestIdr).await?;
                }
                let next = media_registry.viewing(&media_key, &media_peer_id).await;
                if let ViewingAuthority::Denied(reason) = next {
                    return Ok(StreamEnd::ViewingDenied(reason));
                }
                if viewing_authority != next {
                    info!(peer_id = %media_peer_id, authority = ?next, "media viewing authority changed");
                    viewing_authority = next;
                }
            }
            Some(data_channel) = async { if on_data_channel.is_closed() { pending().await } else { on_data_channel.recv().await } } => {
                let label = data_channel.label().await?;
                debug!(data_channel = ?label, "got data channel");

                if label == "streamkit-video-recovery-v1" && !video_recovery_opened {
                    video_recovery_opened = true;
                    video_recovery = Some(data_channel);
                    continue;
                }
                if control_channel.try_add_channel(&label, &data_channel) {
                    continue;
                }
                data_channel.close().await?;
            }
            event = async {
                match &video_recovery {
                    Some(channel) => channel.poll().await,
                    None => pending().await,
                }
            } => {
                match event {
                    Some(DataChannelEvent::OnMessage(message)) if message.is_string => {
                        if matches!(peer_state,RTCPeerConnectionState::Connected)
                            && matches!(viewing_authority, ViewingAuthority::Active)
                            && viewer.feedback(&message.data,video_channel.payload_bytes()) {
                            stream.send_raw(ControlPacket::RequestIdr).await?;
                        }
                    }
                    Some(DataChannelEvent::OnMessage(message)) if !message.is_string && message.data.as_ref() == [1] => {
                        if matches!(peer_state, RTCPeerConnectionState::Connected)
                            && last_video_recovery.is_none_or(|requested| requested.elapsed() >= Duration::from_millis(500))
                            && matches!(media_registry.viewing(&media_key, &media_peer_id).await, ViewingAuthority::Active | ViewingAuthority::Recovering) {
                            last_video_recovery = Some(Instant::now());
                            viewer.request_idr();
                            info!(peer_id=%media_peer_id,"accepted viewer keyframe request");
                            if let Err(err) = stream.send_raw(ControlPacket::RequestIdr).await {
                                warn!(error = %err, "failed to request viewer recovery IDR");
                            }
                        }
                    }
                    None | Some(DataChannelEvent::OnClose) => video_recovery = None,
                    _ => {}
                }
            }
            Some(track) = async { if on_track.is_closed() { pending().await } else { on_track.recv().await } } => {
                debug!("got remote track");

                if let Some(mic_channel) = &mut mic_channel {
                    mic_channel.set_track(track, stream.microphone_sender()).await;
                } else {
                    track.stop().await;
                }
            }
            output = viewer.next() => {
                if let Some(frame)=output {
                    if matches!(peer_state,RTCPeerConnectionState::Connected) && viewer.select(&frame,false) {
                        video_channel.on_frame(frame);
                    }
                } else {
                    stream.send_raw(ControlPacket::RequestIdr).await?;
                }
            }
            result = stream.drive() => {

                let event = result.inspect_err(|error| warn!(%error, "Moonlight upstream stream failed"))?;

                match event.as_ref() {
                    MoonlightStreamEvent::Audio(AudioStreamEvent::OnFrame(frame)) => {
                        if !matches!(peer_state, RTCPeerConnectionState::Connected) {
                            continue;
                        }


                        audio_channel.on_frame(AudioFrame { timestamp: frame.timestamp, buffer: Bytes::copy_from_slice(&frame.buffer) });
                    }
                    MoonlightStreamEvent::Video(VideoStreamEvent::SignalIdr) => {
                        debug!("requesting idr on behalf of the video stream (packet loss likely)");
                        if let Err(err) = stream.send_raw(ControlPacket::RequestIdr).await {
                            warn!(error = %err, "failed to send idr");
                        }
                    }
                    MoonlightStreamEvent::Video(VideoStreamEvent::OnFrame(frame)) => {
                        if !matches!(peer_state, RTCPeerConnectionState::Connected) {
                            continue;
                        }


                        if viewer.select(frame,true) {video_channel.on_frame(frame.clone());}
                    }
                    MoonlightStreamEvent::Control(ControlStreamEvent::Packet(packet)) => {
                        if let ControlPacket::ServerTermination { reason } = &packet {
                            info!(?reason, "relaying host termination to browser");
                            control_channel.send(packet.clone());

                            // Keep SCTP alive until the viewer has received the message
                            // and closed the channel. Closing the peer immediately can
                            // discard the queued termination packet, especially over WAN.
                            let _ = tokio::time::timeout(Duration::from_secs(5), control_channel.drive()).await;

                            return Ok(StreamEnd::HostTerminated);
                        }
                        if let ControlPacket::HdrMode { enabled, sunshine } = &packet {
                            video_channel.set_hdr_enabled(*enabled, *sunshine);
                        }

                        control_channel.send(packet.clone());
                    }
                    _ => {}
                }
            }
            result = video_channel.drive() => {
                let event = result.inspect_err(|error| warn!(%error, "WebRTC video channel failed"))?;

                match event {
                    VideoChannelEvent::SignalIdr => {
                        viewer.request_idr();
                        debug!("requesting idr because the webrtc client requested it");
                        if let Err(err) = stream.send_raw(ControlPacket::RequestIdr).await {
                            warn!(error = %err, "failed to send idr");
                        }
                    }
                }
            }
            reason = control_channel.drive() => {
                return Ok(StreamEnd::ControlClosed(reason));
            }
        }
    }
}

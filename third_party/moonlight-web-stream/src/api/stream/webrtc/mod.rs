use crate::api::stream::webrtc::audio::AudioChannel;
use crate::api::stream::webrtc::control::ControlChannel;
use crate::api::stream::webrtc::ext_color_space::COLOR_SPACE_URI;
use crate::api::stream::webrtc::forward_interceptor::RtcpForwarderInterceptor;
use crate::api::stream::webrtc::microphone::MicChannel;
use crate::api::stream::webrtc::stream::webrtc_loop;
use crate::api::stream::webrtc::video::{VideoChannel, video_rtcp_feedback};
use actix_web::HttpRequest;
use actix_web::web::{Data, Path};
use actix_web::{
    HttpResponse, HttpResponseBuilder, delete, get, http::StatusCode, http::header, options, patch,
    post,
};
use async_trait::async_trait;
use moonlight_common::AppId;
use moonlight_common::crypto::rustcrypto::RustCryptoBackend;
use moonlight_common::stream::audio::AudioConfig;
use moonlight_common::stream::control::ActiveGamepads;
use moonlight_common::stream::proto::MoonlightStreamSetup;
use moonlight_common::stream::tokio::MoonlightStream;
use moonlight_common::stream::video::{
    ColorRange, ColorSpace, VideoCapabilities, VideoFormat, VideoFormats,
};
use moonlight_common::stream::{
    AesIv, AesKey, EncryptionFlags, MoonlightStreamSettings, StreamingConfig,
};
use moonlight_common::webrtc::answer::WebRTCSessionAnswer;
use moonlight_common::webrtc::header::WebRTCLinkHeader;
use moonlight_common::webrtc::offer::WebRTCSessionOffer;
use moonlight_common::webrtc::sdp::Session;
use rtc::ice::network_type::NetworkType;
use rtc::interceptor::{FlexFec03SendBuilder, Registry, Slot};
use rtc::peer_connection::configuration::media_engine::{MIME_TYPE_FLEX_FEC03, MIME_TYPE_OPUS};
use rtc::rtp_transceiver::rtp_sender::{
    RTCPFeedback, RTCRtpCodec, RTCRtpCodecParameters, RTCRtpHeaderExtensionCapability, RtpCodecKind,
};
use std::collections::HashMap;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use std::time::Duration;
use tokio::sync::Notify;
use tokio::sync::mpsc::{self};
use tokio::time::sleep;
use tokio::{select, spawn};
use tracing::{Instrument, debug, debug_span, error, info, instrument, warn};
use uuid::Uuid;
use webrtc::data_channel::DataChannel;
use webrtc::media_stream::track_remote::TrackRemote;
use webrtc::peer_connection::{
    MediaEngine, PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler,
    RTCConfigurationBuilder, RTCIceCandidateInit, RTCIceGatheringState, RTCIceServer,
    RTCPeerConnectionState, RTCSessionDescription, SettingEngineBuilder,
    register_default_interceptors,
};

use crate::api::media_auth::{CloseStreamAccess, StreamAccess};
use crate::api::stream::webrtc::convert::into_webrtc_ice_candidate;
use crate::api::stream::webrtc::ice_servers::generate_ice_servers;
use crate::api::stream::{PACKET_SIZE, apply_role_restrictions};
use crate::app::App;
use crate::app::AppError;
use crate::app::host::HostId;
use crate::app::stream::{ExternalStreamEvent, Stream, StreamId};

const FLEX_FEC_PAYLOAD_TYPE: u8 = 49;
// Six auxiliary input channels plus the client's negotiation channel. These
// are protocol budgets, not queues that grow with the duration of a stream.
const REMOTE_CHANNEL_LIMIT: usize = 7;
const REMOTE_TRACK_LIMIT: usize = 2;
const CONTROL_SEND_BUFFER_BYTES: usize = 64 * 1024;

#[cfg(test)]
mod resource_tests;

mod audio;
mod control;
mod convert;
mod ext_color_space;
mod forward_interceptor;
mod ice_servers;
mod microphone;
mod restart;
mod stream;
mod video;

#[options("")]
pub async fn webrtc_options(
    app: Data<App>,
    _access: StreamAccess,
) -> Result<HttpResponse, AppError> {
    let mut response = HttpResponseBuilder::new(StatusCode::OK);
    response.append_header(("Accept-Post", "application/sdp"));

    // Add ice servers
    let ice_servers = generate_ice_servers(&app).await?;
    for ice_server in ice_servers {
        let username = if ice_server.username.is_empty() {
            None
        } else {
            Some(ice_server.username)
        };
        let credential = if ice_server.credential.is_empty() {
            None
        } else {
            Some(ice_server.credential)
        };

        for url in ice_server.urls {
            let header_value = WebRTCLinkHeader::IceServer {
                url,
                username: username.clone(),
                credential: credential.clone(),
            };

            response.append_header((header::LINK, header_value.to_string()));
        }
    }

    Ok(response.finish())
}

#[get("")]
pub async fn webrtc_get(_access: StreamAccess) -> Result<HttpResponse, AppError> {
    Ok(HttpResponse::MethodNotAllowed().finish())
}

fn opus_codec() -> RTCRtpCodec {
    RTCRtpCodec {
        mime_type: MIME_TYPE_OPUS.to_owned(),
        clock_rate: 48000,
        channels: 2,
        sdp_fmtp_line: "minptime=10;useinbandfec=1".to_owned(),
        rtcp_feedback: vec![RTCPFeedback {
            // negative acknowledgement
            typ: "nack".to_string(),
            parameter: "".to_string(),
        }],
    }
}

fn create_media_engine(video_formats: &HashMap<VideoFormat, RTCRtpCodecParameters>) -> MediaEngine {
    // The media engine contains all supported codecs this peer has
    let mut media_engine = MediaEngine::default();

    // -- register codecs

    // register audio
    media_engine
        .register_codec(
            RTCRtpCodecParameters {
                rtp_codec: opus_codec(),
                payload_type: 111,
            },
            RtpCodecKind::Audio,
        )
        .expect("register audio opus codec");

    // register video
    for codec in video_formats.values() {
        media_engine
            .register_codec(codec.clone(), RtpCodecKind::Video)
            .expect("register video codec");
    }

    // register flex fec codec
    media_engine
        .register_codec(
            RTCRtpCodecParameters {
                rtp_codec: RTCRtpCodec {
                    mime_type: MIME_TYPE_FLEX_FEC03.to_owned(),
                    clock_rate: 90000,
                    channels: 0,
                    sdp_fmtp_line: "repair-window=10000000".to_owned(),
                    rtcp_feedback: video_rtcp_feedback(),
                },
                payload_type: FLEX_FEC_PAYLOAD_TYPE,
            },
            RtpCodecKind::Video,
        )
        .expect("register flex-fec-03 codec");

    // -- register extensions
    const PLAYOUT_DELAY_URI: &str = "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay";

    // register video playout delay
    media_engine
        .register_header_extension(
            RTCRtpHeaderExtensionCapability {
                uri: PLAYOUT_DELAY_URI.to_string(),
            },
            RtpCodecKind::Video,
            None,
        )
        .expect("register playout delay extension");
    // register video color space (hdr)
    media_engine
        .register_header_extension(
            RTCRtpHeaderExtensionCapability {
                uri: COLOR_SPACE_URI.to_string(),
            },
            RtpCodecKind::Video,
            None,
        )
        .expect("register color space extension");

    // register audio playout delay
    media_engine
        .register_header_extension(
            RTCRtpHeaderExtensionCapability {
                uri: PLAYOUT_DELAY_URI.to_string(),
            },
            RtpCodecKind::Audio,
            None,
        )
        .expect("register playout delay extension");

    media_engine
}

struct WebRtcHandler {
    on_ice_gathering_finished: Notify,
    on_data_channel_sender: mpsc::Sender<Arc<dyn DataChannel>>,
    on_track_sender: mpsc::Sender<Arc<dyn TrackRemote>>,
    received_channels: AtomicUsize,
    received_tracks: AtomicUsize,
    resource_failed: AtomicBool,
    stop_requested: AtomicBool,
    recovering: AtomicBool,
    shutdown: Notify,
    peer_state: Mutex<RTCPeerConnectionState>,
}

impl WebRtcHandler {
    fn stop(&self, recovery: bool) {
        // Seal the intent before the media task observes stop_requested. A late
        // recovery DELETE must never retain a stream whose loop has already ended.
        let _state = self.peer_state.lock().expect("lock peer state");
        if !self.stop_requested.load(Ordering::Acquire) {
            self.recovering.store(recovery, Ordering::Release);
            self.stop_requested.store(true, Ordering::Release);
            self.shutdown.notify_one();
        }
    }
}

// A canceled HTTP request must not strand an attachment while gathering candidates.
struct PendingAnswer(Option<Arc<WebRtcHandler>>);
impl Drop for PendingAnswer {
    fn drop(&mut self) {
        if let Some(handler) = self.0.take() {
            handler.stop(false);
        }
    }
}

#[async_trait]
impl PeerConnectionEventHandler for WebRtcHandler {
    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        *self.peer_state.lock().expect("lock peer state") = state;

        info!(state = %state, "webrtc peer state changed");
    }

    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        info!(state = %state, "ice gathering state changed");

        if matches!(state, RTCIceGatheringState::Complete) {
            self.on_ice_gathering_finished.notify_one();
        }
    }

    async fn on_data_channel(&self, data_channel: Arc<dyn DataChannel>) {
        if self.received_channels.fetch_add(1, Ordering::Relaxed) >= REMOTE_CHANNEL_LIMIT
            || self.on_data_channel_sender.try_send(data_channel).is_err()
        {
            self.resource_failed.store(true, Ordering::Release);
        }
    }

    async fn on_track(&self, track: Arc<dyn TrackRemote>) {
        if self.received_tracks.fetch_add(1, Ordering::Relaxed) >= REMOTE_TRACK_LIMIT
            || self.on_track_sender.try_send(track).is_err()
        {
            self.resource_failed.store(true, Ordering::Release);
        }
    }
}

#[post("")]
#[instrument(skip(app, access, request, session_description))]
pub async fn webrtc_post(
    app: Data<App>,
    mut access: StreamAccess,
    request: HttpRequest,
    session_description: String,
) -> Result<HttpResponse, AppError> {
    debug!("received webrtc offer");

    let offer_sdp = Session::parse(session_description.as_bytes())?;
    let session = WebRTCSessionOffer::from_sdp(&offer_sdp).map_err(|_| {
        warn!(
            stage = "offer_extensions",
            "failed to parse stream offer extensions"
        );
        // This previously used Moonlight's 500 response. Retain its status
        // while dropping attribute values from the application error payload.
        AppError::WebRTC
    })?;
    debug!(moonlight_session = ?session, "moonlight session extensions", );

    let Some(host_id) = session.host_id else {
        return Err(AppError::HostNotFound);
    };
    let host_id = HostId(host_id);

    let app_id = AppId(session.app_id);
    let media_key = crate::app::media::MediaSessionKey {
        host_id,
        app_id: crate::app::host::AppId(app_id.0),
    };
    let host = access.open_host(&app, &media_key).await?;
    if !host.is_paired().await? {
        return Err(AppError::HostNotPaired);
    }
    if app
        .config()
        .validate_audio_host(host_id.0, app_id.0, host.address())
        .is_err()
    {
        return Err(AppError::BadRequest);
    }
    let (media_peer_id, managed_session_id) = match &access {
        StreamAccess::Managed(admission) => {
            let connection = admission.connection();
            (
                connection.connection_id.clone(),
                Some(connection.session_id.clone()),
            )
        }
        StreamAccess::Local(_) => (Uuid::new_v4().to_string(), None),
    };

    let replaces = restart::replacement(&request, &access)?;

    // Create offer based on the sdp
    let offer = RTCSessionDescription::offer(session_description)?;

    // -- Create WebRtc peer
    // Create settings
    let mut setting_engine = SettingEngineBuilder::new();
    if let Some(mapping) = app.config().webrtc.nat_1to1.as_ref() {
        setting_engine = setting_engine.with_nat_1to1_ips(
            mapping.ips.clone(),
            into_webrtc_ice_candidate(mapping.ice_candidate_type),
        );
    }

    setting_engine = setting_engine
        .with_include_loopback_candidate(app.config().webrtc.include_loopback_candidates);

    setting_engine = setting_engine.with_ice_timeouts(
        Some(Duration::from_secs(5)),
        Some(Duration::from_secs(15)),
        Some(Duration::from_secs(2)),
    );

    setting_engine = setting_engine.with_network_types(vec![NetworkType::Udp4]);

    // Create video
    let mut video_channel = VideoChannel::new(
        &offer_sdp,
        session.preferred_codecs.unwrap_or(VideoFormats::all()),
    )?;
    let audio_payload =
        audio::offered_opus_payload(&offer_sdp).ok_or(AppError::WebRtcClientCodecNotSupported)?;

    // Create media engine
    let mut media_engine = create_media_engine(video_channel.supported_video_formats());

    let ice_servers = generate_ice_servers(&app).await?;

    // Interceptor Registry
    let interceptor_registry = register_default_interceptors(
        Registry::new()
            .with(
                Slot::FecEncoder,
                FlexFec03SendBuilder::default()
                    // 1 to 5 ratio = 20% fec
                    // moonlight uses 20% by default
                    .with_num_media_packets(5)
                    .with_num_fec_packets(1)
                    .build(),
            )
            // FIR and PLI need Interceptor, See https://github.com/webrtc-rs/webrtc/blob/deaddd32dc4f5f6da06c6267e1bf2e25a64fe222/examples/rtcp-processing/rtcp-processing.rs
            .with(Slot::from(14_000), RtcpForwarderInterceptor::default()),
        &mut media_engine,
    )
    .expect("register default interceptors");

    // For direct managed connections the TCP socket identifies the interface
    // the viewer was able to reach. Explicit NAT mappings own their bind policy.
    let ingress =
        if matches!(&access, StreamAccess::Managed(_)) && app.config().webrtc.nat_1to1.is_none() {
            request.conn_data()
        } else {
            None
        };
    let udp_address = crate::signaling::LocalAddress::media_bind_address(ingress);

    // Initialize senders and receivers for events
    let (on_data_channel_sender, on_data_channel) =
        mpsc::channel::<Arc<dyn DataChannel>>(REMOTE_CHANNEL_LIMIT);
    let (on_track_sender, on_track) = mpsc::channel::<Arc<dyn TrackRemote>>(REMOTE_TRACK_LIMIT);

    let handler = Arc::new(WebRtcHandler {
        peer_state: Mutex::new(RTCPeerConnectionState::New),
        on_ice_gathering_finished: Notify::new(),
        on_data_channel_sender,
        on_track_sender,
        received_channels: AtomicUsize::new(0),
        received_tracks: AtomicUsize::new(0),
        resource_failed: AtomicBool::new(false),
        stop_requested: AtomicBool::new(false),
        recovering: AtomicBool::new(false),
        shutdown: Notify::new(),
    });

    // Create new peer
    let mut builder = PeerConnectionBuilder::default();
    if let Some(range) = &app.config().webrtc.port_range {
        builder = builder.with_udp_port_range(range.min, range.max);
    }
    let peer = builder
        .with_data_channel_send_buffer_limit(CONTROL_SEND_BUFFER_BYTES)
        .with_media_engine(media_engine)
        .with_interceptor_registry(interceptor_registry)
        .with_setting_engine(setting_engine.build())
        .with_udp_addrs(vec![udp_address])
        .with_handler(handler.clone())
        .with_configuration(
            RTCConfigurationBuilder::default()
                .with_ice_servers(
                    ice_servers
                        .iter()
                        .map(|x| RTCIceServer {
                            username: x.username.clone(),
                            credential: x.credential.clone(),
                            urls: x.urls.clone(),
                        })
                        .collect(),
                )
                .build(),
        )
        .build()
        .await?;
    let peer = Arc::new(peer) as Arc<dyn PeerConnection>;

    info!("created server webrtc peer");

    // Set remote description
    if peer.set_remote_description(offer).await.is_err() {
        error!(
            stage = "remote_description",
            "failed to set remote description"
        );

        peer.close().await?;
        return Err(AppError::WebRTC);
    }

    info!("querying client for supported video and audio codecs");

    // Video Formats
    let supported_video_formats = video_channel
        .supported_video_formats()
        .keys()
        .fold(VideoFormats::empty(), |formats, format| {
            formats | format.into_formats()
        });

    // TODO: query microphone support
    let mic_channel = MicChannel::new(&offer_sdp);

    // TODO: query audio support
    let audio_config = Some(AudioConfig::STEREO);

    debug!(
        supported_video_formats = %supported_video_formats,
        audio_config = ?audio_config,
        "found codecs"
    );

    // Cancel connection if no audio or video format was detected as supported
    let Some(_audio_config) = audio_config else {
        error!("failed to start stream because no audio codec is supported by the client");
        return Err(AppError::WebRtcClientCodecNotSupported);
    };

    if supported_video_formats.is_empty() {
        error!("failed to start stream because no video codec is supported by the client");
        return Err(AppError::WebRtcClientCodecNotSupported);
    }

    let mut settings = MoonlightStreamSettings {
        width: session.width,
        height: session.height,
        fps: session.fps,
        fps_x100: session.fps * 100,
        bitrate: session.bitrate,
        packet_size: PACKET_SIZE,
        // There's not need to encrypt video
        encryption_flags: EncryptionFlags::AUDIO | EncryptionFlags::FOUNDATION_MICROPHONE,
        streaming_remotely: StreamingConfig::Auto,
        sops: true,
        hdr: session.hdr,
        supported_video_formats,
        // TODO: what color space / range? is this in the sdp?
        color_space: ColorSpace::Rec709,
        color_range: ColorRange::Limited,
        local_audio_play_mode: session.local_audio_play_mode,
        // TODO: what audio config?
        audio_config: AudioConfig::STEREO,
        gamepads_attached: ActiveGamepads::empty(),
        gamepads_persist_after_disconnect: false,
        // The first viewer must not disable microphone transport for later controllers.
        enable_mic: true,
    };

    // -- Get and Apply Permissions
    let permissions = access.profile(&app).await?.permissions;
    apply_role_restrictions(&permissions, &mut settings);

    // Adjust settings
    let mut adaptation = app.config().webrtc.adaptive;
    adaptation.enabled &= !settings.hdr;
    let server_version = host.version().await?;
    let gfe_version = host.gfe_version().await?;
    let server_codec_mode_support = host.server_codec_mode_support().await?;
    settings.adjust_for_server(server_version, &gfe_version, server_codec_mode_support)?;

    let upstream_kbps = settings.bitrate;

    // Generate key and iv
    let aes_key = AesKey::new_random(&RustCryptoBackend)?;
    let aes_iv = AesIv::new_random(&RustCryptoBackend)?;

    // Start moonlight stream
    info!(settings = ?settings, "starting stream");

    let apps = host.app_list().await?;
    let app_title = apps
        .into_iter()
        .find(|app| app.id == app_id)
        .map(|app| app.title);

    let moonlight_stream = app
        .upstreams()
        .connect(
            media_key.clone(),
            app.media_sessions().clone(),
            media_peer_id.clone(),
            host.address()
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback()),
            || async {
                if let StreamAccess::Managed(admission) = &access {
                    admission.require_live(&app).await?;
                }
                let config = host
                    .start_stream(
                        app_id,
                        &settings,
                        aes_key,
                        aes_iv,
                        // TODO: replace with normal `MoonlightStream::launch`
                        MoonlightStreamSetup::launch_query_parameters(),
                    )
                    .await?;

                info!(config = ?config, "connecting to host");

                let moonlight_stream = match MoonlightStream::connect(
                    config,
                    settings,
                    Arc::new(RustCryptoBackend),
                    VideoCapabilities::default(),
                )
                .await
                {
                    Ok(value) => value,
                    Err(err) => {
                        error!(error = %err, "failed to start stream");
                        return Err(err.into());
                    }
                };
                Ok(moonlight_stream)
            },
        )
        .await?;
    let host_features = moonlight_stream.host_features();
    info!(target = ?moonlight_stream.target_status(), "session local microphone target");

    // Add audio and video track forwarding
    let audio_channel = match AudioChannel::new_track(
        moonlight_stream.audio_setup(),
        &*peer,
        audio_payload,
    )
    .await
    {
        Ok(value) => value,
        Err(err) => {
            error!(error = %err, "failed to add audio track to webrtc peer");

            peer.close().await?;
            return Err(err);
        }
    };
    if let Err(err) = video_channel
        .on_video_format_selected(moonlight_stream.video_setup(), &*peer)
        .await
    {
        error!(error = %err, "failed to add video track to webrtc peer");

        peer.close().await?;
        return Err(err);
    }

    info!("started moonlight stream");

    // -- Create control channel
    let result = ControlChannel::new(&*peer, moonlight_stream.input_sender()).await;
    let control_channel = match result {
        Err(err) => {
            error!("failed to add control stream to webrtc peer");

            peer.close().await?;
            return Err(err);
        }
        Ok(value) => value,
    };

    info!("configured server webrtc peer, waiting for ice gathering to complete");

    // Complete negotiation
    let answer = peer.create_answer(None).await?;

    if peer.set_local_description(answer).await.is_err() {
        error!(
            stage = "local_description",
            "failed to set local description"
        );

        peer.close().await?;
        return Err(AppError::WebRTC);
    }

    if let StreamAccess::Managed(admission) = &access
        && let Err(error) = admission.require_live(&app).await
    {
        let _ = peer.close().await;
        return Err(error);
    }

    // The new upstream subscription is live before the old one is retired.
    // An offer may replace only its own previous stream using a fresh ticket.
    if let Some(previous) = replaces
        && let Err(error) = restart::retire(&app, &mut access, previous).await
    {
        let _ = peer.close().await;
        return Err(error);
    }

    // Register only after negotiation has succeeded. This gives the shared
    // media driver one authoritative attach/detach boundary and avoids
    // exposing half-open SDP offers as online clients.
    let registry = app.media_sessions();
    let attachment = match &access {
        StreamAccess::Managed(admission) => {
            let deadline = tokio::time::Instant::now() + Duration::from_millis(300);
            loop {
                let result = registry.attach_managed(admission.connection()).await;
                // The existing attachment owns all input until the original
                // media task exits. Never remove it from another request.
                if replaces.is_some()
                    && matches!(result, Err(AppError::BadRequest))
                    && tokio::time::Instant::now() < deadline
                {
                    sleep(Duration::from_millis(10)).await;
                    continue;
                }
                break result;
            }
        }
        StreamAccess::Local(_) => {
            registry
                .attach(media_key.clone(), media_peer_id.clone())
                .await
        }
    };
    let generation = match attachment {
        Ok(generation) => generation,
        Err(error) => {
            let _ = peer.close().await;
            if matches!(error, AppError::BadRequest) {
                warn!(peer_id = %media_peer_id, stage = "attach", "overlapping media attachment");
                return Ok(HttpResponse::Conflict().body("MEDIA_ALREADY_ATTACHED"));
            }
            return Err(error);
        }
    };
    if matches!(access, StreamAccess::Local(_))
        && let Err(error) = app
            .media_sessions()
            .claim_controller(&media_key, &media_peer_id, false)
            .await
        && !matches!(&error, AppError::Forbidden)
    {
        app.media_sessions()
            .detach_generation(&media_key, &media_peer_id, generation)
            .await;
        let _ = peer.close().await;
        return Err(error);
    }

    info!(peer_id = %media_peer_id, generation, "attached peer to media session");
    let mut pending = PendingAnswer(Some(handler.clone()));

    // Keep the Moonlight transport alive while STUN/ICE gathering runs. Waiting here can
    // take several seconds when a configured STUN server is unreachable.
    spawn({
        let peer = peer.clone();
        let handler = handler.clone();
        let media_registry = app.media_sessions().clone();
        let cleanup_key = media_key.clone();
        let cleanup_peer_id = media_peer_id.clone();
        let loop_key = media_key.clone();
        let loop_peer_id = media_peer_id.clone();

        async move {
            let result = webrtc_loop(
                moonlight_stream,
                audio_channel,
                video_channel,
                control_channel,
                mic_channel,
                on_data_channel,
                on_track,
                &handler,
                media_registry.clone(),
                loop_key,
                loop_peer_id,
                upstream_kbps,
                adaptation,
            )
            .await;
            handler.stop(false);
            match result {
                Ok(end) => {
                    let (reason, detail) = end.diagnostic();
                    info!(peer_id = %cleanup_peer_id, session_id = ?managed_session_id, reason, detail = ?detail,
                        "ending WebRTC media attachment");
                }
                Err(error) => error!(peer_id = %cleanup_peer_id, session_id = ?managed_session_id, %error,
                    reason = "stream_error", "ending WebRTC media attachment"),
            }

            media_registry.detach_generation(&cleanup_key, &cleanup_peer_id, generation).await;
            info!(peer_id = %cleanup_peer_id, "detached peer from media session");

            info!("stopped main webrtc loop, cleaning up");

            if let Err(err) = peer.close().await {
                warn!(error = %err, "failed to close webrtc peer");
            }

            // IMPORTANT: we need to manually trigger the close event because the peer doesn't do it
            handler
                .on_connection_state_change(RTCPeerConnectionState::Closed)
                .await;
        }
        .instrument(debug_span!("moonlight stream"))
    });

    // Wait for initial ICE gathering within the startup budget.
    select! {
        _ = handler.on_ice_gathering_finished.notified() => {},
        _ = sleep(Duration::from_secs(4)) => {
            warn!("Couldn't fully gather ice candidates after 4 seconds! Sending response regardless of uncomplete ice gathering state.");
        }
    }

    // Use the local description with video and audio tracks, control channel and all ice candidates included
    if handler.stop_requested.load(Ordering::Acquire) {
        return Err(AppError::StreamClosed);
    }
    if let StreamAccess::Managed(admission) = &access {
        admission.require_live(&app).await?;
    }
    let answer = peer.local_description().await.ok_or(AppError::WebRTC)?;

    // Append additional data to the response
    let mut answer_sdp = Session::parse(answer.sdp.as_bytes())?;
    let additional_answer = WebRTCSessionAnswer {
        app_name: app_title,
        microphone: host_features.microphone,
        native_touch: host_features.native_touch,
    };
    additional_answer.apply(&mut answer_sdp);

    let mut answer = Vec::new();
    answer_sdp
        .write(&mut answer)
        .map_err(|_| AppError::WebRTCSdp)?;
    let answer = String::from_utf8_lossy(&answer).to_string();

    info!("sending answer to client");

    // Add stream to the list of streams
    let (event_sender, mut event_receiver) = mpsc::channel(20);
    let stream = match &access {
        StreamAccess::Local(user) => Stream::new(&app, user, event_sender).await?,
        StreamAccess::Managed(admission) => {
            Stream::new_managed(&app, admission, event_sender).await?
        }
    };
    let stream_id = stream.id();
    debug!(stream_id = ?stream_id, "registered stream inside of the app");

    spawn({
        let peer = peer.clone();
        let handler = handler.clone();

        let registry = app.media_sessions().clone();
        async move {
            let mut ice_generation = 0u32;
            loop {
                let event = select! {
                    _ = sleep(Duration::from_secs(10)) => {
                        let state = {
                            *handler.peer_state.lock().expect("lock peer state")
                        };

                        // Check if the connection was closed
                        if matches!(state, RTCPeerConnectionState::Closed) {
                            // Close this thread -> drops receiver -> the stream will be cleaned up on the app
                            return;
                        }

                        continue;
                    }
                    event = event_receiver.recv() => event
                };
                let Some(event) = event else {
                    // The channel was closed, shouldn't happen
                    warn!("the external event receiver was closed");
                    return;
                };

                match event {
                    ExternalStreamEvent::RestartIce {
                        generation: next,
                        offer,
                        deadline,
                        reply,
                    } => {
                        if reply.is_closed() {
                            continue;
                        }
                        let result = if next <= ice_generation {
                            Err(crate::app::stream::RestartFailure::Stale)
                        } else if handler.stop_requested.load(Ordering::Acquire)
                            || !registry
                                .admitted_attachment(&media_key, &media_peer_id, generation)
                                .await
                        {
                            Err(crate::app::stream::RestartFailure::Closed)
                        } else if tokio::time::Instant::now() >= deadline {
                            Err(crate::app::stream::RestartFailure::Timeout)
                        } else {
                            ice_generation = next;
                            tokio::time::timeout_at(deadline, restart::answer(&*peer, offer))
                                .await
                                .unwrap_or(Err(crate::app::stream::RestartFailure::Timeout))
                        };
                        let _ = reply.send(result);
                    }
                    ExternalStreamEvent::WebRTCAddIceCandidate { ice_sdp_frag } => {
                        for line in ice_sdp_frag.lines() {
                            #[allow(clippy::collapsible_if)]
                            if let Some(candidate) = line.strip_prefix("a=") {
                                if peer
                                    .add_ice_candidate(RTCIceCandidateInit {
                                        candidate: candidate.to_string(),
                                        ..Default::default()
                                    })
                                    .await
                                    .is_err()
                                {
                                    warn!(
                                        stage = "trickle_ice",
                                        "failed to add trickle ice candidate"
                                    );
                                } else {
                                    debug!(stage = "trickle_ice", "added remote ice candidate");
                                };
                            }
                        }
                    }
                    ExternalStreamEvent::Recover | ExternalStreamEvent::Stop => {
                        let recovery = matches!(event, ExternalStreamEvent::Recover);
                        info!(recovery, generation, "closing the stream");
                        // The media loop owns teardown and closes the peer after
                        // deciding whether to retain the upstream for recovery.
                        handler.stop(recovery);
                        return;
                    }
                }
            }
        }
        .instrument(debug_span!("external event handler", stream_id = ?stream_id))
    });

    debug!(stage = "answer_response", "sending answer to client");

    pending.0 = None;
    let mut response = HttpResponse::Created();
    if matches!(access, StreamAccess::Managed(_)) {
        response.insert_header(("X-Stream-Ice-Restart", "1"));
    }

    // Set location
    let path_prefix = &app.config().web_server.url_path_prefix;
    response.insert_header((
        "Location",
        format!("{path_prefix}/api/host/stream/webrtc/{}", stream_id.0),
    ));

    Ok(response.content_type("application/sdp").body(answer))
}

#[patch("/{stream_id}")]
pub async fn webrtc_patch(
    app: Data<App>,
    mut access: StreamAccess,
    stream_id: Path<u32>,
    request: HttpRequest,
    body: String,
) -> Result<HttpResponse, AppError> {
    let stream_id = StreamId(stream_id.into_inner());

    let stream = app.stream_by_id(stream_id).await?;

    match request.headers().get(header::CONTENT_TYPE) {
        Some(x)
            if x.to_str()
                .is_ok_and(|mime| mime.split(';').next() == Some("application/sdp")) =>
        {
            restart::patch(&app, &mut access, &stream, &request, body).await
        }
        Some(x)
            if x.to_str()
                .map(|x| x.starts_with("application/trickle-ice-sdpfrag"))
                .unwrap_or(false) =>
        {
            // Fragments are trickle only. A managed restart is a full authenticated SDP offer.
            if let Some("*") = request
                .headers()
                .get(header::IF_MATCH)
                .and_then(|v| v.to_str().ok())
            {
                Ok(HttpResponse::UnprocessableEntity().finish())
            } else {
                access
                    .send_event(
                        &stream,
                        ExternalStreamEvent::WebRTCAddIceCandidate { ice_sdp_frag: body },
                    )
                    .await?;

                Ok(HttpResponse::NoContent().finish())
            }
        }
        _ => Ok(HttpResponse::UnsupportedMediaType().finish()),
    }
}

#[delete("/{stream_id}")]
#[instrument(skip(app, access, request))]
pub async fn webrtc_delete(
    request: HttpRequest,
    app: Data<App>,
    access: CloseStreamAccess,
    stream_id: Path<u32>,
) -> Result<HttpResponse, AppError> {
    let stream_id = StreamId(stream_id.into_inner());

    let stream = app.stream_by_id(stream_id).await?;

    let CloseStreamAccess(mut access) = access;
    let recovery = matches!(access, StreamAccess::Managed(_))
        && request
            .headers()
            .get("x-stream-recovery")
            .is_some_and(|v| v == "1");
    let event = if recovery {
        ExternalStreamEvent::Recover
    } else {
        ExternalStreamEvent::Stop
    };
    access.send_event(&stream, event).await?;
    Ok(HttpResponse::Ok().finish())
}

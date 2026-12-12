use super::*;
use std::net::SocketAddr;

#[tokio::test]
async fn native_channels_cannot_expand_the_remote_handoff_queue() {
    let (on_data_channel_sender, channels) = mpsc::channel(REMOTE_CHANNEL_LIMIT);
    let (on_track_sender, _tracks) = mpsc::channel(REMOTE_TRACK_LIMIT);
    let handler = Arc::new(WebRtcHandler {
        on_ice_gathering_finished: Notify::new(),
        on_data_channel_sender,
        on_track_sender,
        received_channels: AtomicUsize::new(0),
        received_tracks: AtomicUsize::new(0),
        resource_failed: AtomicBool::new(false),
        stop_requested: AtomicBool::new(false),
        recovering: AtomicBool::new(false),
        shutdown: Notify::new(),
        peer_state: Mutex::new(RTCPeerConnectionState::New),
    });
    let peer = PeerConnectionBuilder::default()
        .with_handler(handler.clone())
        .with_udp_addrs(vec![
            "127.0.0.1:0"
                .parse::<SocketAddr>()
                .expect("test loopback address"),
        ])
        .with_data_channel_send_buffer_limit(CONTROL_SEND_BUFFER_BYTES)
        .build()
        .await
        .expect("create native peer");
    for index in 0..REMOTE_CHANNEL_LIMIT {
        let channel = peer
            .create_data_channel(&format!("channel-{index}"), None)
            .await
            .expect("create accepted native data channel");
        handler.on_data_channel(channel).await;
    }
    assert!(!handler.resource_failed.load(Ordering::Acquire));
    let extra = peer
        .create_data_channel("excess", None)
        .await
        .expect("create excess native data channel");
    handler.on_data_channel(extra).await;
    assert!(handler.resource_failed.load(Ordering::Acquire));
    assert_eq!(channels.len(), REMOTE_CHANNEL_LIMIT);
    peer.close().await.expect("close native peer");
    drop(PendingAnswer(Some(handler.clone())));
    assert!(handler.stop_requested.load(Ordering::Acquire));
    handler.stop(true);
    assert!(
        !handler.recovering.load(Ordering::Acquire),
        "late recovery must not extend a canceled peer"
    );
}

#[tokio::test]
async fn full_offer_restarts_the_existing_loopback_transport() -> anyhow::Result<()> {
    use rtc::peer_connection::transport::RTCIceTransportState;

    async fn local(peer: &dyn PeerConnection) -> anyhow::Result<RTCSessionDescription> {
        Ok(tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let Some(desc) = peer.local_description().await
                    && desc
                        .sdp
                        .lines()
                        .any(|line| line.starts_with("a=candidate:"))
                {
                    return desc;
                }
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await?)
    }

    async fn connected(peer: &dyn PeerConnection) -> anyhow::Result<()> {
        for _ in 0..200 {
            if let Some(sctp) = peer.sctp().await
                && matches!(
                    sctp.transport().ice_transport().state().await?,
                    RTCIceTransportState::Connected | RTCIceTransportState::Completed
                )
            {
                return Ok(());
            }
            sleep(Duration::from_millis(25)).await;
        }
        anyhow::bail!("ICE did not recover")
    }

    struct Events;
    #[async_trait]
    impl PeerConnectionEventHandler for Events {}

    let builder = || {
        PeerConnectionBuilder::default()
            .with_handler(Arc::new(Events))
            .with_setting_engine(
                SettingEngineBuilder::new()
                    .with_include_loopback_candidate(true)
                    .build(),
            )
            .with_udp_addrs(vec!["127.0.0.1:0".parse::<SocketAddr>().expect("loopback")])
    };
    let client = builder().build().await?;
    let gateway = builder().build().await?;
    let _channel = client
        .create_data_channel("streamkit-video-recovery-v1", None)
        .await?;
    client
        .set_local_description(client.create_offer(None).await?)
        .await?;
    gateway
        .set_remote_description(local(&client).await?)
        .await?;
    gateway
        .set_local_description(gateway.create_answer(None).await?)
        .await?;
    client
        .set_remote_description(local(&gateway).await?)
        .await?;
    connected(&client).await?;
    client.restart_ice().await?;
    client
        .set_local_description(client.create_offer(None).await?)
        .await?;
    let offer = local(&client).await?.sdp;
    let answer = tokio::time::timeout(
        Duration::from_millis(650),
        restart::answer(&gateway, offer.clone()),
    )
    .await?
    .expect("restart on existing resource");
    client
        .set_remote_description(RTCSessionDescription::answer(answer)?)
        .await?;
    connected(&client).await?;
    assert!(matches!(
        restart::answer(&gateway, offer).await,
        Err(crate::app::stream::RestartFailure::Invalid)
    ));
    client.close().await?;
    gateway.close().await?;
    Ok(())
}

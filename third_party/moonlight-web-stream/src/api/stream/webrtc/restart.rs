//! Managed ICE restarts use the existing resource owner and a full SDP offer.
//! The resource's single event consumer serializes updates with trickle and close.
use super::{
    App, AppError, ExternalStreamEvent, HttpRequest, HttpResponse, PeerConnection,
    RTCSessionDescription, Stream, StreamAccess, StreamId,
};
use crate::app::stream::RestartFailure;
use actix_web::http::header;
use std::time::Duration;
use tokio::{
    sync::oneshot,
    time::{Instant, timeout_at},
};
use tracing::info;

pub(super) fn replacement(
    request: &HttpRequest,
    access: &StreamAccess,
) -> Result<Option<StreamId>, AppError> {
    let Some(previous) = request.headers().get("x-stream-replaces") else {
        return Ok(None);
    };
    if !matches!(access, StreamAccess::Managed(_)) {
        return Err(AppError::Forbidden);
    }
    previous
        .to_str()
        .ok()
        .and_then(|value| value.parse().ok())
        .map(|id| Some(StreamId(id)))
        .ok_or(AppError::BadRequest)
}

pub(super) async fn retire(
    app: &App,
    access: &mut StreamAccess,
    previous: StreamId,
) -> Result<(), AppError> {
    // The old ID can already be gone if DELETE completed on another socket.
    // Only its own event handler may detach the old generation.
    let result = match app.stream_by_id(previous).await {
        Ok(stream) => tokio::time::timeout(
            Duration::from_millis(300),
            access.send_event(&stream, ExternalStreamEvent::Recover),
        )
        .await
        .map_err(|_| AppError::WebRTC)?,
        Err(error) => Err(error),
    };
    match result {
        Err(AppError::StreamClosed) => Ok(()),
        other => other,
    }
}

pub(super) async fn patch(
    app: &App,
    access: &mut StreamAccess,
    stream: &Stream,
    request: &HttpRequest,
    offer: String,
) -> Result<HttpResponse, AppError> {
    if !matches!(access, StreamAccess::Managed(_)) {
        return Err(AppError::Forbidden);
    }
    if offer.len() > 96 * 1024 {
        return Ok(HttpResponse::PayloadTooLarge().finish());
    }
    if !request
        .headers()
        .get(header::IF_MATCH)
        .is_some_and(|value| value == "*")
    {
        return Ok(HttpResponse::PreconditionFailed().finish());
    }
    let generation = request
        .headers()
        .get("x-stream-ice-generation")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u32>().ok())
        .filter(|n| *n > 0)
        .ok_or(AppError::BadRequest)?;
    let start = Instant::now();
    let deadline = start + Duration::from_millis(650);
    let (reply, result) = oneshot::channel();
    let event = ExternalStreamEvent::RestartIce {
        generation,
        offer,
        deadline,
        reply,
    };
    let response = timeout_at(deadline, async {
        access.send_event(stream, event).await?;
        let result = result.await.map_err(|_| AppError::StreamClosed)?;
        if let StreamAccess::Managed(admission) = access {
            admission.require_live(app).await?;
        }
        Ok::<_, AppError>(result)
    })
    .await;
    let reply = match response {
        Ok(Ok(Ok(answer))) => HttpResponse::Ok()
            .insert_header((header::CACHE_CONTROL, "no-store"))
            .content_type("application/sdp")
            .body(answer),
        Ok(Err(error)) => return Err(error),
        Ok(Ok(Err(RestartFailure::Stale))) => HttpResponse::Conflict().finish(),
        Ok(Ok(Err(RestartFailure::Invalid))) => HttpResponse::UnprocessableEntity().finish(),
        Ok(Ok(Err(RestartFailure::Closed))) => return Err(AppError::StreamClosed),
        Ok(Ok(Err(RestartFailure::Failed))) => return Err(AppError::WebRTC),
        Ok(Ok(Err(RestartFailure::Timeout))) | Err(_) => HttpResponse::GatewayTimeout().finish(),
    };
    info!(
        stream_id = stream.id().0,
        generation,
        status = reply.status().as_u16(),
        elapsed_ms = start.elapsed().as_millis() as u64,
        "ICE restart signaling"
    );
    Ok(reply)
}

fn transport_only(previous: &str, offer: &str) -> bool {
    // The authenticated peer can refresh its path, never its DTLS identity,
    // media sections, BUNDLE routing or track directions on this endpoint.
    fn shape(sdp: &str) -> Vec<(&str, Option<&str>)> {
        sdp.lines()
            .filter_map(|line| {
                if line.starts_with("m=") {
                    let mut fields = line.split_ascii_whitespace();
                    Some((fields.next()?, fields.nth(1)))
                } else if line.starts_with("a=mid:")
                    || line.starts_with("a=group:BUNDLE ")
                    || line.starts_with("a=fingerprint:")
                    || matches!(
                        line,
                        "a=sendonly" | "a=recvonly" | "a=sendrecv" | "a=inactive"
                    )
                {
                    Some((line, None))
                } else {
                    None
                }
            })
            .collect()
    }
    if !offer.lines().any(|l| l.starts_with("a=fingerprint:")) || shape(previous) != shape(offer) {
        return false;
    }
    // Permit bundled credentials repeated across sections, never duplicate
    // attributes within a section. Do not accept a partially refreshed offer.
    let mut seen = [false; 2];
    let attrs = ["a=ice-ufrag:", "a=ice-pwd:"];
    let old = attrs.map(|attr| {
        previous
            .lines()
            .filter_map(|line| line.strip_prefix(attr))
            .collect::<std::collections::HashSet<_>>()
    });
    let mut session_credentials = false;
    let mut media = false;
    for line in offer.lines() {
        if line.starts_with("m=") {
            if seen[0] != seen[1] || (media && !session_credentials && !seen[0]) {
                return false;
            }
            if !media {
                session_credentials = seen[0];
            }
            media = true;
            seen = [false; 2];
        }
        for (index, attr) in attrs.iter().enumerate() {
            if let Some(value) = line.strip_prefix(attr) {
                if seen[index]
                    || value.is_empty()
                    || value.contains(char::is_whitespace)
                    || old[index].is_empty()
                    || old[index].contains(value)
                {
                    return false;
                }
                seen[index] = true;
            }
        }
    }
    media && seen[0] == seen[1] && (session_credentials || seen[0])
}

pub(super) async fn answer(
    peer: &dyn PeerConnection,
    offer: String,
) -> Result<String, RestartFailure> {
    let previous = peer
        .remote_description()
        .await
        .ok_or(RestartFailure::Closed)?;
    if !transport_only(&previous.sdp, &offer) {
        return Err(RestartFailure::Invalid);
    }
    let desc = RTCSessionDescription::offer(offer).map_err(|_| RestartFailure::Invalid)?;
    // webrtc-rs detects a remote restart from the new credentials and
    // preserves the server's existing sockets, DTLS transport and tracks.
    peer.set_remote_description(desc)
        .await
        .map_err(|_| RestartFailure::Failed)?;
    let answer = peer
        .create_answer(None)
        .await
        .map_err(|_| RestartFailure::Failed)?;
    peer.set_local_description(answer)
        .await
        .map_err(|_| RestartFailure::Failed)?;
    // Host candidates are sufficient for LAN. Do not block on relay gathering.
    loop {
        let desc = peer
            .local_description()
            .await
            .ok_or(RestartFailure::Closed)?;
        if desc
            .sdp
            .lines()
            .any(|line| line.starts_with("a=candidate:"))
        {
            return Ok(desc.sdp);
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restart_requires_new_credentials_and_same_fingerprint_and_tracks() {
        let offer = "m=video 9 UDP/TLS/RTP/SAVPF 103\r\na=mid:0\r\na=recvonly\r\na=fingerprint:sha-256 AA\r\na=ice-ufrag:old\r\na=ice-pwd:prior\r\n";
        let fresh = offer.replace("old", "next").replace("prior", "fresh");
        assert!(transport_only(offer, &fresh));
        assert!(!transport_only(offer, &offer.replace("old", "next")));
        assert!(!transport_only(offer, &offer.replace("prior", "fresh")));
        assert!(!transport_only(offer, &fresh.replace("AA", "BB")));
        assert!(!transport_only(
            offer,
            &fresh.replace("UDP/TLS/RTP/SAVPF", "RTP/AVP")
        ));
        assert!(!transport_only(
            offer,
            &format!("{fresh}a=ice-pwd:extra\r\n")
        ));
        assert!(!transport_only(offer, &fresh.replace("next", " ")));
        assert!(transport_only(&offer.repeat(2), &fresh.repeat(2)));
        assert!(!transport_only(
            &offer.repeat(2),
            &format!("{fresh}{}", fresh.replace("a=ice-pwd:fresh", ""))
        ));
        assert!(!transport_only(
            offer,
            &fresh.replace("recvonly", "sendrecv")
        ));
        assert!(!transport_only(offer, &fresh.replace("mid:0", "mid:2")));
    }
}

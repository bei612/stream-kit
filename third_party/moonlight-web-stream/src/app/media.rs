use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::SystemTime,
};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::Sha256;

use tokio::sync::RwLock;

use super::{
    AppError,
    admission::MediaConnection,
    control_state::{ViewingAuthority, ViewingDenial, now_ms},
    host::{AppId, HostId},
};

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct MediaSessionKey {
    pub host_id: HostId,
    pub app_id: AppId,
}

#[derive(Clone, Debug, Deserialize)]
pub struct MediaTicketClaims {
    pub purpose: String,
    pub session_id: String,
    pub connection_id: String,
    pub host_id: i64,
    pub app_id: i64,
    pub role: String,
    pub exp: i64,
    pub iat: i64,
}

#[derive(Deserialize)]
struct MediaTicketHeader {
    alg: String,
    typ: String,
}

pub fn verify_media_ticket(token: &str, secret: &str) -> Result<MediaTicketClaims, AppError> {
    if secret.is_empty() || token.len() > 8192 {
        return Err(AppError::Unauthorized);
    }
    let mut parts = token.split('.');
    let (header, payload, signature) =
        match (parts.next(), parts.next(), parts.next(), parts.next()) {
            (Some(header), Some(payload), Some(signature), None) => (header, payload, signature),
            _ => return Err(AppError::Unauthorized),
        };
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).map_err(|_| AppError::Unauthorized)?;
    mac.update(format!("{header}.{payload}").as_bytes());
    let provided = URL_SAFE_NO_PAD
        .decode(signature)
        .map_err(|_| AppError::Unauthorized)?;
    mac.verify_slice(&provided)
        .map_err(|_| AppError::Unauthorized)?;
    let header: MediaTicketHeader = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(header)
            .map_err(|_| AppError::Unauthorized)?,
    )
    .map_err(|_| AppError::Unauthorized)?;
    if header.alg != "HS256" || header.typ != "MEDIA" {
        return Err(AppError::Unauthorized);
    }
    let claims: MediaTicketClaims = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(payload)
            .map_err(|_| AppError::Unauthorized)?,
    )
    .map_err(|_| AppError::Unauthorized)?;
    if claims.purpose != "stream-media"
        || claims.session_id.is_empty()
        || claims.connection_id.is_empty()
        || claims.exp <= chrono_like_now()
        || claims.iat <= 0
        || claims.iat > chrono_like_now() + 5
        || claims.exp <= claims.iat
        || claims.exp.saturating_sub(claims.iat) > 120
        || !matches!(claims.role.as_str(), "controller" | "viewer")
    {
        return Err(AppError::Unauthorized);
    }
    Ok(claims)
}

fn chrono_like_now() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

#[derive(Debug)]
struct PeerAttachment {
    generation: u64,
    session_id: Option<String>,
}

#[derive(Debug)]
struct MediaSessionState {
    // Membership and controller identity are independent. Managed authority is
    // always read from the signed projection, never a cached per-peer role.
    peers: HashMap<String, PeerAttachment>,
    control_epoch: u64,
    controller_id: Option<String>,
}

/// A command is bound to both durable ownership and a physical attachment.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ControlGrant {
    pub peer_id: String,
    session_id: String,
    epoch: u64,
    attachment: u64,
}

impl ControlGrant {
    pub fn matches_remote(&self, binding: &stream_kit_audio_target::admission::Binding) -> bool {
        self.session_id == binding.session_id
            && self.peer_id == binding.connection_id
            && self.epoch == binding.control_epoch
    }
}

/// Microphone data also belongs to the target selected at ingress. Changing a
/// target must not redirect already queued speech or revoke keyboard ownership.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MicrophoneGrant {
    pub controller: ControlGrant,
    pub target_epoch: u64,
}

#[derive(Clone, Debug)]
pub struct MediaSessionRegistry {
    pub control: Arc<RwLock<super::control_state::ControlState>>,
    generation: Arc<AtomicU64>,
    sessions: Arc<RwLock<HashMap<MediaSessionKey, MediaSessionState>>>,
}

impl Default for MediaSessionRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaSessionRegistry {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(RwLock::new(HashMap::new())),
            control: Default::default(),
            generation: Arc::new(AtomicU64::new(1)),
        }
    }

    pub async fn attach(&self, key: MediaSessionKey, peer_id: String) -> Result<u64, AppError> {
        let mut sessions = self.sessions.write().await;
        self.attach_locked(&mut sessions, key, peer_id, None)
    }

    fn attach_locked(
        &self,
        sessions: &mut HashMap<MediaSessionKey, MediaSessionState>,
        key: MediaSessionKey,
        peer_id: String,
        session_id: Option<String>,
    ) -> Result<u64, AppError> {
        let session = sessions.entry(key).or_insert_with(|| MediaSessionState {
            peers: HashMap::new(),
            control_epoch: 0,
            controller_id: None,
        });
        if session.peers.contains_key(&peer_id) {
            return Err(AppError::BadRequest);
        }
        let generation = self.next_generation()?;
        session.peers.insert(
            peer_id,
            PeerAttachment {
                generation,
                session_id,
            },
        );
        Ok(generation)
    }

    pub async fn attach_managed(&self, connection: &MediaConnection) -> Result<u64, AppError> {
        let control = self.control.read().await;
        let mut sessions = self.sessions.write().await;
        if !connection.admitted(&control, now_ms()) {
            return Err(AppError::Unauthorized);
        }
        // Keep the signed projection fixed through attachment. Completing a
        // slow offer after the short lease expired cannot open a new stream.
        self.attach_locked(
            &mut sessions,
            connection.key.clone(),
            connection.connection_id.clone(),
            Some(connection.session_id.clone()),
        )
    }

    pub async fn admitted_attachment(
        &self,
        key: &MediaSessionKey,
        peer_id: &str,
        generation: u64,
    ) -> bool {
        let control = self.control.read().await;
        let sessions = self.sessions.read().await;
        let now = now_ms();
        sessions
            .get(key)
            .and_then(|session| session.peers.get(peer_id))
            .is_some_and(|attachment| {
                attachment.generation == generation
                    && control.admits(key, peer_id, now)
                    && control.session(key, now).is_some_and(|session| {
                        attachment.session_id.as_deref() == Some(session.session_id.as_str())
                    })
            })
    }

    #[cfg(test)]
    pub async fn detach(&self, key: &MediaSessionKey, peer_id: &str) -> Option<()> {
        let generation = self
            .sessions
            .read()
            .await
            .get(key)?
            .peers
            .get(peer_id)?
            .generation;
        self.detach_generation(key, peer_id, generation).await
    }

    /// Old cleanup tasks cannot remove a newly attached peer sharing the connection ID.
    pub async fn detach_generation(
        &self,
        key: &MediaSessionKey,
        peer_id: &str,
        generation: u64,
    ) -> Option<()> {
        let mut sessions = self.sessions.write().await;
        let session = sessions.get_mut(key)?;
        if session.peers.get(peer_id)?.generation != generation {
            return None;
        }
        session.peers.remove(peer_id)?;

        if session.controller_id.as_deref() == Some(peer_id) {
            session.controller_id = None;
        }
        if session.peers.is_empty() {
            sessions.remove(key);
        }
        Some(())
    }

    pub async fn claim_controller(
        &self,
        key: &MediaSessionKey,
        peer_id: &str,
        force: bool,
    ) -> Result<(), AppError> {
        let mut sessions = self.sessions.write().await;
        let session = sessions.get_mut(key).ok_or(AppError::StreamClosed)?;
        if !session.peers.contains_key(peer_id) {
            return Err(AppError::StreamClosed);
        }
        if let Some(current) = session.controller_id.as_deref()
            && current != peer_id
            && !force
        {
            return Err(AppError::Forbidden);
        }
        if session.controller_id.as_deref() != Some(peer_id) {
            session.control_epoch = self.next_generation()?;
            session.controller_id = Some(peer_id.to_owned());
        }
        Ok(())
    }

    fn next_generation(&self) -> Result<u64, AppError> {
        self.generation
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_add(1))
            .map_err(|_| AppError::StreamClosed)
    }

    pub async fn with_controller<T>(
        &self,
        key: &MediaSessionKey,
        peer_id: &str,
        action: impl FnOnce(ControlGrant) -> T,
    ) -> Option<T> {
        self.with_runtime(key, |_, grant| {
            grant.filter(|g| g.peer_id == peer_id).map(action)
        })
        .await
        .flatten()
    }

    pub async fn with_microphone<T>(
        &self,
        key: &MediaSessionKey,
        peer_id: &str,
        action: impl FnOnce(&super::control_state::AudioPolicy, MicrophoneGrant) -> T,
    ) -> Option<T> {
        self.with_runtime(key, |policy, grant| {
            grant
                .filter(|g| g.peer_id == peer_id && policy.microphone_enabled)
                .map(|controller| {
                    action(
                        policy,
                        MicrophoneGrant {
                            controller,
                            target_epoch: policy.target.epoch,
                        },
                    )
                })
        })
        .await
        .flatten()
    }

    pub async fn viewing(&self, key: &MediaSessionKey, peer_id: &str) -> ViewingAuthority {
        let control = self.control.read().await;
        let sessions = self.sessions.read().await;
        let Some(attachment) = sessions
            .get(key)
            .and_then(|session| session.peers.get(peer_id))
        else {
            return ViewingAuthority::Denied(ViewingDenial::ConnectionRemoved);
        };
        match attachment.session_id.as_deref() {
            Some(session_id) => control.viewing(key, session_id, peer_id, now_ms()),
            None if !control.required => ViewingAuthority::Active,
            None => ViewingAuthority::Denied(ViewingDenial::ConnectionRemoved),
        }
    }

    /// One atomic boundary for input, microphone and output. Both projection
    /// and attachment locks remain held until the synchronous operation ends.
    pub async fn with_runtime<T>(
        &self,
        key: &MediaSessionKey,
        action: impl FnOnce(&super::control_state::AudioPolicy, Option<ControlGrant>) -> T,
    ) -> Option<T> {
        let control = self.control.read().await;
        let sessions = self.sessions.read().await;
        if control.required {
            let now = now_ms();
            let session = control.session(key, now)?;
            let controller = &session.controller_connection_id;
            let grant = sessions
                .get(key)
                .and_then(|s| s.peers.get(controller))
                .filter(|attachment| {
                    attachment.session_id.as_deref() == Some(session.session_id.as_str())
                        && control.controls(key, controller, now)
                })
                .map(|attachment| ControlGrant {
                    peer_id: controller.clone(),
                    session_id: session.session_id.clone(),
                    epoch: session.control_epoch,
                    attachment: attachment.generation,
                });
            return Some(action(&session.audio, grant));
        }
        let session = sessions.get(key)?;
        let grant = session.controller_id.as_ref().and_then(|id| {
            session.peers.get(id).map(|attachment| ControlGrant {
                peer_id: id.clone(),
                session_id: String::new(),
                epoch: session.control_epoch,
                attachment: attachment.generation,
            })
        });
        Some(action(&Default::default(), grant))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn grants_distinguish_reattach_and_coalesced_managed_transfer() {
        use super::super::control_state::{StateEnvelope, now_ms};
        let registry = MediaSessionRegistry::new();
        let now = now_ms();
        let fixture = || {
            let mut state: StateEnvelope = serde_json::from_str(include_str!(
                "../../../../contracts/media-state/v3.fixture.json"
            ))
            .expect("fixture");
            state.issued_at_ms = now;
            state.expires_at_ms = now + 10000;
            state.sessions[0].host_id = 1;
            state.sessions[0].app_id = 2;
            for c in &mut state.sessions[0].connections {
                c.expires_at_ms = now + 10000;
                c.watch_expires_at_ms = Some(now + 40000);
            }
            state
        };
        registry.control.write().await.required = true;
        registry
            .control
            .write()
            .await
            .apply(fixture(), now)
            .expect("initial state");
        registry
            .attach_managed(&managed_connection())
            .await
            .expect("attach");
        let old = registry
            .with_controller(&key(), "client-a", |g| g)
            .await
            .expect("grant");
        let mut heartbeat = fixture();
        heartbeat.issued_at_ms += 1;
        heartbeat.sessions[0].revision += 1;
        registry
            .control
            .write()
            .await
            .apply(heartbeat, now + 1)
            .expect("heartbeat");
        assert_eq!(
            registry.with_controller(&key(), "client-a", |g| g).await,
            Some(old.clone())
        );
        let mut transfer = fixture();
        transfer.issued_at_ms += 2;
        transfer.sessions[0].revision += 3;
        transfer.sessions[0].control_epoch += 2;
        registry
            .control
            .write()
            .await
            .apply(transfer, now + 2)
            .expect("coalesced transfer");
        let new = registry
            .with_controller(&key(), "client-a", |g| g)
            .await
            .expect("new grant");
        assert_ne!(
            old, new,
            "same controller ID must not revive old queued commands"
        );
        registry.detach(&key(), "client-a").await.expect("detach");
        registry
            .attach_managed(&managed_connection())
            .await
            .expect("reattach");
        let reattached = registry
            .with_controller(&key(), "client-a", |g| g)
            .await
            .expect("reattached grant");
        assert_ne!(
            new, reattached,
            "old physical transport must not survive reconnect"
        );
        assert_eq!(reattached.epoch, new.epoch);
        assert!(
            registry
                .detach_generation(&key(), "client-a", new.attachment)
                .await
                .is_none()
        );
        assert!(
            !registry
                .admitted_attachment(&key(), "client-a", new.attachment)
                .await
        );
        assert!(
            registry
                .admitted_attachment(&key(), "client-a", reattached.attachment)
                .await
        );
    }

    #[tokio::test]
    async fn standalone_transfer_also_invalidates_queued_grants() {
        let registry = MediaSessionRegistry::new();
        registry.attach(key(), "a".into()).await.expect("attach a");
        registry.attach(key(), "b".into()).await.expect("attach b");
        registry
            .claim_controller(&key(), "a", false)
            .await
            .expect("claim a");
        let old = registry
            .with_controller(&key(), "a", |g| g)
            .await
            .expect("grant");
        registry
            .claim_controller(&key(), "b", true)
            .await
            .expect("transfer b");
        registry
            .claim_controller(&key(), "a", true)
            .await
            .expect("transfer a");
        let new = registry
            .with_controller(&key(), "a", |g| g)
            .await
            .expect("grant");
        assert_ne!(old, new);
    }

    fn signed_ticket(exp: i64, role: &str) -> String {
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"HS256","typ":"MEDIA"}"#);
        let payload = URL_SAFE_NO_PAD.encode(
            serde_json::to_vec(&serde_json::json!({
                "purpose": "stream-media", "session_id": "session", "connection_id": "peer",
            "host_id": 1, "app_id": 2, "role": role, "exp": exp, "iat": chrono_like_now()
            }))
            .expect("media authority test setup must succeed"),
        );
        let input = format!("{header}.{payload}");
        let mut mac = Hmac::<Sha256>::new_from_slice(b"test-secret")
            .expect("media authority test setup must succeed");
        mac.update(input.as_bytes());
        format!(
            "{input}.{}",
            URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
        )
    }

    #[test]
    fn ticket_admission_rejects_expired_forged_and_invalid_roles() {
        let now = chrono_like_now();
        let valid = signed_ticket(now + 120, "controller");
        assert!(verify_media_ticket(&valid, "test-secret").is_ok());
        assert!(verify_media_ticket(&valid, "wrong-secret").is_err());
        assert!(verify_media_ticket(&valid, "").is_err());
        assert!(verify_media_ticket(&signed_ticket(now, "viewer"), "test-secret").is_err());
        assert!(verify_media_ticket(&signed_ticket(now + 120, "admin"), "test-secret").is_err());
        assert!(verify_media_ticket(&(valid + ".extra"), "test-secret").is_err());
    }

    fn key() -> MediaSessionKey {
        MediaSessionKey {
            host_id: HostId(1),
            app_id: AppId(2),
        }
    }

    fn managed_connection() -> MediaConnection {
        MediaConnection {
            key: key(),
            session_id: "session-test".into(),
            connection_id: "client-a".into(),
        }
    }

    #[tokio::test]
    async fn attached_viewing_grace_does_not_restore_input_or_admit_new_media() {
        use super::super::control_state::StateEnvelope;

        let registry = MediaSessionRegistry::new();
        let connection = managed_connection();
        let key = &connection.key;
        let peer = &connection.connection_id;
        let now = now_ms();
        let projection = |offset, control_deadline| {
            let mut snapshot: StateEnvelope = serde_json::from_str(include_str!(
                "../../../../contracts/media-state/v3.fixture.json"
            ))
            .expect("fixture");
            snapshot.issued_at_ms = now + offset;
            snapshot.expires_at_ms = now + 10_000;
            let session = &mut snapshot.sessions[0];
            session.host_id = key.host_id.0;
            session.app_id = key.app_id.0;
            session.connections[0].expires_at_ms = control_deadline;
            session.connections[0].watch_expires_at_ms = Some(control_deadline + 30_000);
            session.connections.truncate(1);
            snapshot
        };
        {
            let mut control = registry.control.write().await;
            control.required = true;
            control
                .apply(projection(0, now + 15_000), now)
                .expect("admit the managed viewer");
        }
        registry
            .attach_managed(&connection)
            .await
            .expect("attach while the short lease is live");
        let grant_before = registry
            .with_controller(key, peer, |grant| grant)
            .await
            .expect("initial control grant");

        let mut grace = projection(1, now - 1);
        grace.sessions[0].revision += 1;
        grace.sessions[0].control_epoch = grace.sessions[0].revision;
        grace.sessions[0].controller_connection_id.clear();
        registry
            .control
            .write()
            .await
            .apply(grace, now + 1)
            .expect("disconnect publishes a view-only connection");
        assert_eq!(
            registry.viewing(key, peer).await,
            ViewingAuthority::Recovering
        );
        assert!(matches!(
            registry.attach_managed(&connection).await,
            Err(AppError::Unauthorized)
        ));
        assert!(registry.with_controller(key, peer, |_| ()).await.is_none());
        assert!(
            registry
                .with_microphone(key, peer, |_, _| ())
                .await
                .is_none()
        );

        let mut recovered = projection(2, now + 15_000);
        recovered.sessions[0].revision += 2;
        recovered.sessions[0].control_epoch = recovered.sessions[0].revision;
        registry
            .control
            .write()
            .await
            .apply(recovered, now + 2)
            .expect("publish a fresh grant");
        assert_eq!(registry.viewing(key, peer).await, ViewingAuthority::Active);
        let grant_after = registry
            .with_controller(key, peer, |grant| grant)
            .await
            .expect("fresh control grant on the same physical attachment");
        assert_ne!(grant_after, grant_before);
        assert_eq!(grant_after.attachment, grant_before.attachment);

        let mut replacement = projection(3, now + 15_000);
        replacement.sessions[0].session_id = "replacement".into();
        registry
            .control
            .write()
            .await
            .apply(replacement, now + 3)
            .expect("publish a replacement session");
        assert_eq!(
            registry.viewing(key, peer).await,
            ViewingAuthority::Denied(ViewingDenial::SessionReplaced)
        );
        assert!(registry.with_controller(key, peer, |_| ()).await.is_none());
        assert!(
            registry
                .with_microphone(key, peer, |_, _| ())
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn only_one_controller_is_active() {
        let registry = MediaSessionRegistry::new();
        registry
            .attach(key(), "a".into())
            .await
            .expect("media authority test setup must succeed");
        registry
            .attach(key(), "b".into())
            .await
            .expect("media authority test setup must succeed");
        registry
            .claim_controller(&key(), "a", false)
            .await
            .expect("media authority test setup must succeed");
        assert!(registry.claim_controller(&key(), "b", false).await.is_err());
        assert!(
            registry
                .with_controller(&key(), "b", |_| ())
                .await
                .is_none()
        );
        registry
            .claim_controller(&key(), "b", true)
            .await
            .expect("media authority test setup must succeed");
        assert!(
            registry
                .with_controller(&key(), "b", |_| ())
                .await
                .is_some()
        );
        assert!(
            registry
                .with_controller(&key(), "a", |_| ())
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn queued_input_is_rejected_after_controller_transfer_or_detach() {
        let registry = MediaSessionRegistry::new();
        registry
            .attach(key(), "a".into())
            .await
            .expect("media authority test setup must succeed");
        registry
            .attach(key(), "b".into())
            .await
            .expect("media authority test setup must succeed");
        registry
            .claim_controller(&key(), "a", false)
            .await
            .expect("media authority test setup must succeed");
        assert_eq!(registry.with_controller(&key(), "a", |_| 1).await, Some(1));
        registry
            .claim_controller(&key(), "b", true)
            .await
            .expect("media authority test setup must succeed");
        assert!(
            registry
                .with_controller(&key(), "a", |_| panic!("revoked input sent"))
                .await
                .is_none()
        );
        assert_eq!(registry.with_controller(&key(), "b", |_| 2).await, Some(2));
        registry
            .detach(&key(), "b")
            .await
            .expect("media authority test setup must succeed");
        assert!(
            registry
                .with_controller(&key(), "b", |_| panic!("detached microphone sent"))
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn microphone_target_change_invalidates_queued_grant_without_revoking_input() {
        use super::super::control_state::{StateEnvelope, now_ms};
        let registry = MediaSessionRegistry::new();
        let now = now_ms();
        registry.control.write().await.required = true;
        let mut prior_microphone = None;
        let mut prior_input = None;
        for (step, epoch) in [3, 8, 9].into_iter().enumerate() {
            let mut state: StateEnvelope = serde_json::from_str(include_str!(
                "../../../../contracts/media-state/v3.fixture.json"
            ))
            .expect("target switch regression setup or operation must succeed");
            state.issued_at_ms = now + step as i64;
            state.expires_at_ms = now + 10000;
            let session = &mut state.sessions[0];
            session.host_id = 1;
            session.app_id = 2;
            session.revision = 7 + step as u64;
            session.audio.target.epoch = epoch;
            session.audio.target.render_device_id = format!("render-{epoch}");
            session.audio.target.capture_device_id = format!("capture-{epoch}");
            for connection in &mut session.connections {
                connection.expires_at_ms = now + 10000;
                connection.watch_expires_at_ms = Some(now + 40000);
            }
            registry
                .control
                .write()
                .await
                .apply(state, now + step as i64)
                .expect("target switch regression setup or operation must succeed");
            if step == 0 {
                registry
                    .attach_managed(&managed_connection())
                    .await
                    .expect("attach the managed viewer");
            }
            let current = registry
                .with_microphone(&key(), "client-a", |_, grant| grant)
                .await
                .expect("target switch regression setup or operation must succeed");
            let input = registry
                .with_controller(&key(), "client-a", |grant| grant)
                .await
                .expect("target switch regression setup or operation must succeed");
            assert_eq!(current.target_epoch, epoch);
            if let Some(prior) = prior_microphone {
                assert_ne!(
                    current, prior,
                    "old queued speech cannot enter the new target"
                );
            }
            if let Some(prior) = prior_input {
                assert_eq!(
                    input, prior,
                    "audio routing does not revoke keyboard ownership"
                );
            }
            prior_microphone = Some(current);
            prior_input = Some(input);
        }
    }

    #[tokio::test]
    async fn audio_output_uses_live_authority_under_the_publication_lock() {
        use super::super::control_state::{StateEnvelope, now_ms};
        let registry = MediaSessionRegistry::new();
        let now = now_ms();
        let mut state: StateEnvelope = serde_json::from_str(include_str!(
            "../../../../contracts/media-state/v3.fixture.json"
        ))
        .expect("media authority test setup must succeed");
        state.issued_at_ms = now;
        state.expires_at_ms = now + 10000;
        state.sessions[0].host_id = 1;
        state.sessions[0].app_id = 2;
        for connection in &mut state.sessions[0].connections {
            connection.expires_at_ms = now + 10000;
            connection.watch_expires_at_ms = Some(now + 40000);
        }
        {
            let mut control = registry.control.write().await;
            control.required = true;
            control
                .apply(state, now)
                .expect("media authority test setup must succeed");
        }
        assert_eq!(
            registry
                .with_runtime(&key(), |_, controller| controller.map(|g| g.peer_id))
                .await,
            Some(None)
        );
        registry
            .attach_managed(&managed_connection())
            .await
            .expect("attach controller transport");
        assert_eq!(
            registry
                .with_runtime(&key(), |policy, controller| {
                    assert!(
                        registry.control.try_write().is_err(),
                        "publication must retain authority lock"
                    );
                    assert!(policy.microphone_enabled);
                    assert!(
                        registry.sessions.try_write().is_err(),
                        "publication must retain membership lock"
                    );
                    controller.map(|g| g.peer_id)
                })
                .await,
            Some(Some("client-a".to_owned()))
        );

        assert_eq!(
            registry.with_controller(&key(), "client-a", |_| 1).await,
            Some(1)
        );
        registry
            .detach(&key(), "client-a")
            .await
            .expect("detach controller transport");
        assert!(
            registry
                .with_controller(&key(), "client-a", |_| panic!("detached input delivered"))
                .await
                .is_none()
        );
        assert!(
            registry
                .with_microphone(&key(), "client-a", |_, _| panic!(
                    "detached microphone delivered"
                ))
                .await
                .is_none()
        );
        assert_eq!(
            registry
                .with_runtime(&key(), |_, controller| controller.map(|g| g.peer_id))
                .await,
            Some(None)
        );

        // Removing a session in the next signed projection prevents output;
        // no old buffered microphone can be published after this boundary.
        registry
            .control
            .write()
            .await
            .apply(
                StateEnvelope {
                    schema_version: 3,
                    issued_at_ms: now + 1,
                    expires_at_ms: now + 10000,
                    sessions: vec![],
                },
                now + 1,
            )
            .expect("media authority test setup must succeed");
        assert!(
            registry
                .with_runtime(&key(), |_, _| panic!("revoked session published audio"))
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn detaching_controller_releases_session_control() {
        let registry = MediaSessionRegistry::new();
        registry
            .attach(key(), "a".into())
            .await
            .expect("media authority test setup must succeed");
        registry
            .claim_controller(&key(), "a", false)
            .await
            .expect("media authority test setup must succeed");
        registry
            .detach(&key(), "a")
            .await
            .expect("media authority test setup must succeed");
        assert!(registry.sessions.read().await.is_empty());
    }
}

//! Platform media authority is separate from local gateway accounts and from
//! the node's paired Sunshine identity. No viewer becomes a gateway user.
use super::{
    App, AppError, RequestClient,
    control_state::{ControlState, ViewingAuthority, now_ms},
    host::{AppId, HostId},
    media::{MediaSessionKey, verify_media_ticket},
};
use moonlight_common::{
    high::tokio::MoonlightHost,
    http::{ClientIdentifier, ClientSecret, ServerIdentifier},
};
use std::sync::Arc;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MediaConnection {
    pub key: MediaSessionKey,
    pub session_id: String,
    pub connection_id: String,
}

impl MediaConnection {
    pub(super) fn admitted(&self, control: &ControlState, now: i64) -> bool {
        control.admits(&self.key, &self.connection_id, now)
            && control
                .session(&self.key, now)
                .is_some_and(|s| s.session_id == self.session_id)
    }
}

#[derive(Clone, Debug)]
pub struct MediaAdmission {
    connection: MediaConnection,
}

impl MediaAdmission {
    pub async fn verify(app: &App, token: &str) -> Result<Self, AppError> {
        let admission = Self::verify_claims(app, token)?;
        admission.require_live(app).await?;
        Ok(admission)
    }

    pub async fn verify_for_close(app: &App, token: &str) -> Result<Self, AppError> {
        let admission = Self::verify_claims(app, token)?;
        let control = app.media_sessions().control.read().await;
        let connection = admission.connection();
        match control.viewing(
            &connection.key,
            &connection.session_id,
            &connection.connection_id,
            now_ms(),
        ) {
            ViewingAuthority::Active | ViewingAuthority::Recovering => Ok(admission),
            ViewingAuthority::Denied(_) => Err(AppError::Unauthorized),
        }
    }

    fn verify_claims(app: &App, token: &str) -> Result<Self, AppError> {
        let secret = app
            .config()
            .web_server
            .media_ticket_secret
            .as_deref()
            .ok_or(AppError::Unauthorized)?;
        let claims = verify_media_ticket(token, secret)?;
        let key = MediaSessionKey {
            host_id: HostId(u32::try_from(claims.host_id).map_err(|_| AppError::Unauthorized)?),
            app_id: AppId(u32::try_from(claims.app_id).map_err(|_| AppError::Unauthorized)?),
        };
        Ok(Self {
            connection: MediaConnection {
                key,
                session_id: claims.session_id,
                connection_id: claims.connection_id,
            },
        })
    }

    pub fn connection(&self) -> &MediaConnection {
        &self.connection
    }

    pub async fn require_live(&self, app: &App) -> Result<(), AppError> {
        let state = app.media_sessions().control.read().await;
        if self.connection.admitted(&state, now_ms()) {
            Ok(())
        } else {
            Err(AppError::Unauthorized)
        }
    }

    pub fn authorize_target(&self, key: &MediaSessionKey) -> Result<(), AppError> {
        if &self.connection.key == key {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    pub async fn open_host(
        &self,
        app: &App,
        key: &MediaSessionKey,
    ) -> Result<Arc<MoonlightHost<RequestClient>>, AppError> {
        self.authorize_target(key)?;
        self.require_live(app).await?;
        let stored = app.inner.storage.get_host(key.host_id).await?;
        let pair = stored.pair_info.ok_or(AppError::HostNotPaired)?;
        let identity = pair
            .client_unique_id
            .filter(|id| !id.trim().is_empty())
            .ok_or(AppError::HostNotPaired)?;
        let host =
            MoonlightHost::<RequestClient>::new(stored.address, stored.http_port, Some(identity))?;
        host.set_identity(
            ClientIdentifier::from_pem(pair.client_certificate),
            ClientSecret::from_pem(pair.client_private_key),
            ServerIdentifier::from_pem(pair.server_certificate),
        )
        .await?;
        Ok(Arc::new(host))
    }
}

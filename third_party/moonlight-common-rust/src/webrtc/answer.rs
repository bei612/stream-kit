use std::str::FromStr;

use sdp_types::Session;

use crate::{
    error::{Error, parse_number_as_bool},
    stream::{NATIVE_TOUCH_ATTRIBUTE, native_touch_capability},
    webrtc::{bool_to_number_str, push},
};

const ERROR_CONTEXT: &str = "webrtc sdp answer";

pub struct WebRTCSessionAnswer {
    /// The name of the app that was started.
    pub app_name: Option<String>,
    /// If the server supports microphone passthrough.
    pub microphone: bool,
    /// Generation-specific native touch support. Legacy hosts omit the attribute.
    pub native_touch: Option<bool>,
}

impl FromStr for WebRTCSessionAnswer {
    type Err = Error;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let session = Session::parse(s.as_bytes())?;

        Self::from_sdp(&session)
    }
}

impl WebRTCSessionAnswer {
    pub fn from_sdp(session: &Session) -> Result<Self, Error> {
        let mut app_name = None;
        let mut microphone = false;
        let native_touch = native_touch_capability(
            session
                .attributes
                .iter()
                .filter(|attr| attr.attribute == NATIVE_TOUCH_ATTRIBUTE)
                .map(|attr| attr.value.as_deref()),
        );

        for attr in &session.attributes {
            let Some(value) = &attr.value else {
                continue;
            };

            match attr.attribute.as_str() {
                "x-moonlight-app-name" => app_name = attr.value.clone(),
                "x-moonlight-microphone" => {
                    microphone =
                        parse_number_as_bool(ERROR_CONTEXT, "x-moonlight-microphone", value)?;
                }
                _ => {}
            }
        }

        Ok(Self {
            app_name,
            microphone,
            native_touch,
        })
    }

    pub fn apply(&self, session: &mut Session) {
        if let Some(app_name) = &self.app_name {
            push(session, "x-moonlight-app-name", app_name);
        }
        if let Some(available) = self.native_touch {
            push(
                session,
                NATIVE_TOUCH_ATTRIBUTE,
                bool_to_number_str(available),
            );
        }
        if self.microphone {
            push(session, "x-moonlight-microphone", bool_to_number_str(true));
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use sdp_types::Session;

    fn base_session() -> Session {
        Session::parse(
            b"v=0\r\n\
              o=- 0 0 IN IP4 127.0.0.1\r\n\
              s=-\r\n\
              t=0 0\r\n",
        )
        .unwrap()
    }

    #[test]
    fn parses_empty_answer() {
        let session = base_session();

        let answer = WebRTCSessionAnswer::from_sdp(&session).unwrap();

        assert_eq!(answer.app_name, None);
        assert_eq!(answer.native_touch, None);
        assert!(!answer.microphone);
    }

    #[test]
    fn invalid_duplicate_and_media_only_touch_declarations_preserve_playback() {
        for attributes in [
            "a=x-stream-kit-native-touch:unsupported\r\n",
            "a=x-stream-kit-native-touch:1\r\na=x-stream-kit-native-touch:0\r\n",
            "m=audio 9 RTP/AVP 0\r\na=x-stream-kit-native-touch:1\r\n",
        ] {
            let sdp = format!("v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n{attributes}");
            assert_eq!(
                sdp.parse::<WebRTCSessionAnswer>().unwrap().native_touch,
                None
            );
        }
    }

    #[test]
    fn parses_app_name() {
        let session = Session::parse(
            b"v=0\r\n\
              o=- 0 0 IN IP4 127.0.0.1\r\n\
              s=-\r\n\
              t=0 0\r\n\
              a=x-moonlight-app-name:Steam\r\n",
        )
        .unwrap();

        let answer = WebRTCSessionAnswer::from_sdp(&session).unwrap();

        assert_eq!(answer.app_name.as_deref(), Some("Steam"));
        assert!(!answer.microphone);
    }

    #[test]
    fn parses_microphone_flag() {
        let session = Session::parse(
            b"v=0\r\n\
              o=- 0 0 IN IP4 127.0.0.1\r\n\
              s=-\r\n\
              t=0 0\r\n\
              a=x-moonlight-microphone:1\r\n",
        )
        .unwrap();

        let answer = WebRTCSessionAnswer::from_sdp(&session).unwrap();

        assert!(answer.microphone);
    }

    #[test]
    fn rejects_invalid_microphone_flag() {
        let session = Session::parse(
            b"v=0\r\n\
              o=- 0 0 IN IP4 127.0.0.1\r\n\
              s=-\r\n\
              t=0 0\r\n\
              a=x-moonlight-microphone:not-a-bool\r\n",
        )
        .unwrap();

        assert!(WebRTCSessionAnswer::from_sdp(&session).is_err());
    }

    #[test]
    fn apply_writes_attributes() {
        let mut session = base_session();

        WebRTCSessionAnswer {
            app_name: Some("Steam".to_string()),
            microphone: true,
            native_touch: Some(true),
        }
        .apply(&mut session);

        let parsed = WebRTCSessionAnswer::from_sdp(&session).unwrap();

        assert_eq!(parsed.app_name.as_deref(), Some("Steam"));
        assert!(parsed.microphone);
        assert_eq!(parsed.native_touch, Some(true));
    }

    #[test]
    fn apply_omits_false_microphone() {
        let mut session = base_session();

        WebRTCSessionAnswer {
            app_name: Some("Steam".to_string()),
            microphone: false,
            native_touch: Some(false),
        }
        .apply(&mut session);

        let parsed = WebRTCSessionAnswer::from_sdp(&session).unwrap();

        assert_eq!(parsed.app_name.as_deref(), Some("Steam"));
        assert!(!parsed.microphone);
        assert_eq!(parsed.native_touch, Some(false));
    }

    #[test]
    fn parses_from_str() {
        let s = "v=0\r\n\
                 o=- 0 0 IN IP4 127.0.0.1\r\n\
                 s=-\r\n\
                 t=0 0\r\n\
                 a=x-moonlight-app-name:Steam\r\n\
                 a=x-moonlight-microphone:1\r\n";

        let answer = WebRTCSessionAnswer::from_str(s).unwrap();

        assert_eq!(answer.app_name.as_deref(), Some("Steam"));
        assert!(answer.microphone);
    }
}

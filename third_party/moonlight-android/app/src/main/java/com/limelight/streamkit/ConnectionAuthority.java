package com.limelight.streamkit;

/** Immutable control-plane snapshot; media tickets never grant controller authority. */
public final class ConnectionAuthority {
    private static final long MAX_WATCH_GRACE_MS = 30000;

    public enum Role { VIEWER, CONTROLLER }
    public final String sessionId;
    public final String connectionId;
    public final long revision;
    public final long controlEpoch;
    public final Role role;
    public final boolean microphoneEnabled;
    public final boolean exhibition;
    public final boolean exhibitionAutoMicrophone;
    public final boolean exhibitionMutePlayback;
    public final boolean canStopRemote;
    public final long watchGraceMs;
    private final String connectionToken;

    public ConnectionAuthority(String sessionId, String connectionId, String connectionToken,
                               long revision, long controlEpoch, Role role, boolean microphoneEnabled) {
        this(sessionId, connectionId, connectionToken, revision, controlEpoch, role, microphoneEnabled, false);
    }

    public ConnectionAuthority(String sessionId, String connectionId, String connectionToken,
                               long revision, long controlEpoch, Role role, boolean microphoneEnabled, boolean exhibition) {
        this(sessionId, connectionId, connectionToken, revision, controlEpoch, role, microphoneEnabled,
                exhibition, exhibition, exhibition);
    }

    public ConnectionAuthority(String sessionId, String connectionId, String connectionToken,
                               long revision, long controlEpoch, Role role, boolean microphoneEnabled,
                               boolean exhibition, boolean autoMicrophone, boolean mutePlayback) {
        this(sessionId, connectionId, connectionToken, revision, controlEpoch, role, microphoneEnabled,
                exhibition, autoMicrophone, mutePlayback, false);
    }

    public ConnectionAuthority(String sessionId, String connectionId, String connectionToken,
                               long revision, long controlEpoch, Role role, boolean microphoneEnabled,
                               boolean exhibition, boolean autoMicrophone, boolean mutePlayback, boolean canStopRemote) {
        this(sessionId, connectionId, connectionToken, revision, controlEpoch, role, microphoneEnabled,
                exhibition, autoMicrophone, mutePlayback, canStopRemote, 0);
    }

    public ConnectionAuthority(String sessionId, String connectionId, String connectionToken,
                               long revision, long controlEpoch, Role role, boolean microphoneEnabled,
                               boolean exhibition, boolean autoMicrophone, boolean mutePlayback, boolean canStopRemote,
                               long watchGraceMs) {
        if (!identifier(sessionId) || !identifier(connectionId) || connectionToken == null ||
                connectionToken.isEmpty() || connectionToken.length() > 8192 ||
                connectionToken.matches("(?s).*\\s.*") || role == null ||
                !version(revision) || !version(controlEpoch) || watchGraceMs < 0 || watchGraceMs > MAX_WATCH_GRACE_MS) {
            throw new IllegalArgumentException("Invalid connection authority snapshot");
        }
        this.sessionId = sessionId;
        this.connectionId = connectionId;
        this.connectionToken = connectionToken;
        this.revision = revision;
        this.controlEpoch = controlEpoch;
        this.role = role;
        this.microphoneEnabled = microphoneEnabled;
        this.exhibition = exhibition && role == Role.CONTROLLER;
        this.exhibitionAutoMicrophone = this.exhibition && autoMicrophone;
        this.exhibitionMutePlayback = this.exhibition && mutePlayback;
        this.canStopRemote = canStopRemote && role == Role.CONTROLLER;
        this.watchGraceMs = watchGraceMs;
    }

    private static boolean identifier(String value) {
        return value != null && value.matches("[A-Za-z0-9_-]{1,128}");
    }

    private static boolean version(long value) {
        return value >= 0 && value <= 9007199254740991L;
    }

    public String authorization() { return "Bearer " + connectionToken; }

    @Override
    public String toString() {
        return "ConnectionAuthority{role=" + role + ", revision=" + revision +
                ", controlEpoch=" + controlEpoch + ", credentials=[redacted]}";
    }
}

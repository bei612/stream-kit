package com.limelight.streamkit;

/**
 * Serialized authority reducer shared by transport, heartbeat and Android lifecycle callbacks.
 * A caller must stop physical capture when canSendMicrophone() becomes false.
 * Server-side leases and epochs remain authoritative for all submitted input/audio.
 */
public final class AuthorityState {
    private ConnectionAuthority current;
    private boolean foreground;
    private boolean transportReady;
    private boolean microphoneConsent;
    private boolean microphoneFocus = true;
    private boolean authorityFresh;
    private long generation;
    private long microphoneRequestSequence;

    /** Opaque, single-use UI request bound to this connection's current authority. */
    public static final class MicrophoneRequest {
        private final AuthorityState owner;
        private final long generation, sequence;
        private MicrophoneRequest(AuthorityState owner, long generation, long sequence) {
            this.owner = owner; this.generation = generation; this.sequence = sequence;
        }
    }

    /** Invalidates every outstanding callback and clears previous session consent. */
    public synchronized long begin() {
        current = null;
        transportReady = false;
        microphoneConsent = false;
        authorityFresh = false;
        ++microphoneRequestSequence;
        return ++generation;
    }

    public synchronized void stop() { begin(); }
    public synchronized long generation() { return generation; }
    public synchronized ConnectionAuthority snapshot() { return current; }

    public synchronized boolean apply(long requestGeneration, ConnectionAuthority next) {
        if (requestGeneration != generation) return false;
        if (next == null) throw new IllegalArgumentException("Missing connection authority");
        if (current != null) {
            if (!current.sessionId.equals(next.sessionId) ||
                    !current.connectionId.equals(next.connectionId)) {
                suspend();
                throw new IllegalArgumentException("Connection identity changed");
            }
            if (next.revision < current.revision) return false;
            if (next.controlEpoch < current.controlEpoch ||
                    (next.revision == current.revision &&
                            (next.controlEpoch != current.controlEpoch || next.role != current.role ||
                                    next.microphoneEnabled != current.microphoneEnabled))) {
                suspend();
                throw new IllegalArgumentException("Inconsistent connection authority version");
            }
            if (next.controlEpoch != current.controlEpoch || next.role != current.role ||
                    next.microphoneEnabled != current.microphoneEnabled) muteMicrophone();
        }
        current = next;
        authorityFresh = true;
        if (next.role != ConnectionAuthority.Role.CONTROLLER || !next.microphoneEnabled) {
            microphoneConsent = false;
        }
        return true;
    }

    public synchronized void setForeground(boolean value) {
        foreground = value;
        if (!value) suspend();
    }

    public synchronized void setTransportReady(long requestGeneration, boolean value) {
        if (requestGeneration != generation) return;
        transportReady = value;
        if (!value) suspend();
    }

    /** Called on permission denial, authority failure, lease loss or network interruption. */
    public synchronized void suspend() {
        muteMicrophone();
        pauseTransport();
    }

    /** Preserve previously granted intent during same-connection transport repair. */
    public synchronized void pauseTransport() {
        transportReady = false;
        pauseForAuthorityRefresh();
    }

    /** Stop local input and capture while keeping an otherwise working media transport. */
    public synchronized void pauseForAuthorityRefresh() {
        authorityFresh = false;
        ++microphoneRequestSequence;
        // Late successes from before interruption cannot reactivate capture or input.
        ++generation;
    }

    /** An in-flight heartbeat from this same generation may still return a fresh server snapshot. */
    public synchronized boolean expireAuthority() {
        if (!authorityFresh) return false;
        authorityFresh = false;
        ++microphoneRequestSequence;
        return true;
    }

    public synchronized boolean isAwaitingRefresh() {
        return foreground && transportReady && current != null && !authorityFresh;
    }

    public synchronized boolean isAwaitingController() {
        return foreground && current != null && current.role == ConnectionAuthority.Role.CONTROLLER
                && (!transportReady || !authorityFresh);
    }

    /** Only an explicit UI action with RECORD_AUDIO granted may call this method. */
    public synchronized boolean requestMicrophone(boolean permissionGranted) {
        return completeMicrophoneRequest(beginMicrophoneRequest(), permissionGranted);
    }

    public synchronized MicrophoneRequest beginMicrophoneRequest() {
        if (!canSendInput() || !current.microphoneEnabled) return null;
        return new MicrophoneRequest(this, generation, ++microphoneRequestSequence);
    }

    /** A delayed Android permission result cannot grant consent to a later controller/session. */
    public synchronized boolean completeMicrophoneRequest(MicrophoneRequest request, boolean permissionGranted) {
        if (request == null || request.owner != this || request.generation != generation ||
                request.sequence != microphoneRequestSequence) return false;
        ++microphoneRequestSequence;
        microphoneConsent = permissionGranted && canSendInput() && current.microphoneEnabled;
        return microphoneConsent;
    }

    public synchronized void muteMicrophone() { microphoneConsent = false; ++microphoneRequestSequence; }

    public enum RemoteStopAccess { AVAILABLE, VERIFYING, UNAVAILABLE }

    public synchronized RemoteStopAccess remoteStopAccess() {
        if (current == null || !current.canStopRemote) return RemoteStopAccess.UNAVAILABLE;
        return canSendInput() ? RemoteStopAccess.AVAILABLE : RemoteStopAccess.VERIFYING;
    }

    /** A prompt binds to a control epoch, not the credential or revision refreshed by a heartbeat. */
    synchronized ConnectionAuthority confirmedRemoteStop(ConnectionAuthority confirmed) {
        return confirmed != null && remoteStopAccess() == RemoteStopAccess.AVAILABLE &&
                confirmed.sessionId.equals(current.sessionId) && confirmed.connectionId.equals(current.connectionId) &&
                confirmed.controlEpoch == current.controlEpoch ? current : null;
    }

    public synchronized boolean canSendInput() {
        return foreground && transportReady && authorityFresh && current != null &&
                current.role == ConnectionAuthority.Role.CONTROLLER;
    }

    public synchronized void setMicrophoneFocus(boolean granted) {
        microphoneFocus = granted;
        if (!granted) ++microphoneRequestSequence;
    }

    public synchronized boolean microphoneRequested() { return microphoneConsent; }

    public synchronized boolean canSendMicrophone() {
        return microphoneFocus && canSendInput() && current.microphoneEnabled && microphoneConsent;
    }
}

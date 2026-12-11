package com.limelight.streamkit;

import java.util.concurrent.atomic.AtomicLong;

/** Monotonic deadlines for the currently admitted transport. Only server replies renew authority. */
public final class SessionContinuity {
    private static final long AUTHORITY_AGE_MS = 12000;
    private static final long CONNECTION_LEASE_MS = 15000;
    private static final long MEDIA_GRACE_MS = 5000;
    private long authoritySentAt;
    private long disconnectedAt = -1;
    private int heartbeatFailures;
    private long retryNotBefore;

    public enum HeartbeatFailure { RETRY_WITH_AUTHORITY, RETRY_WITHOUT_AUTHORITY, RESUME_AUTHORITY, RECOVER }
    public enum VideoAction { NONE, REQUEST_KEY_FRAME, RECONNECT }

    /** One peer owns this clock. The renderer records actual EGL buffer swaps. */
    public static final class VideoPresentation {
        private static final long FIRST_FRAME_MS = 10000;
        private static final long STALL_MS = 5000;
        private static final long RECOVERY_MS = 5000;
        private final AtomicLong lastPresentedAt = new AtomicLong(-1);
        private long connectedAt = -1;
        private long requestedAt = -1;

        void connected(long now) {
            if (connectedAt < 0)
                connectedAt = now;
        }

        void disconnected() {
            connectedAt = requestedAt = -1;
        }

        void presented(long now) {
            lastPresentedAt.set(now);
        }

        boolean hasPresented() {
            return connectedAt >= 0 && lastPresentedAt.get() >= connectedAt;
        }

        VideoAction check(long now) {
            if (connectedAt < 0) return VideoAction.NONE;
            long lastFrame = lastPresentedAt.get();
            if (lastFrame >= requestedAt && lastFrame >= connectedAt)
                requestedAt = -1;
            if (requestedAt >= 0)
                return now - requestedAt >= RECOVERY_MS ? VideoAction.RECONNECT : VideoAction.NONE;
            long deadline = lastFrame >= connectedAt ? lastFrame + STALL_MS : connectedAt + FIRST_FRAME_MS;
            if (now < deadline) return VideoAction.NONE;
            requestedAt = now;
            return VideoAction.REQUEST_KEY_FRAME;
        }
    }

    public void confirmed(long sentAt) {
        authoritySentAt = sentAt;
        heartbeatFailures = 0;
        retryNotBefore = 0;
    }

    public boolean disconnected(long now) {
        if (disconnectedAt >= 0) return false;
        disconnectedAt = now;
        return true;
    }

    public boolean clearMediaGrace() {
        boolean wasDisconnected = disconnectedAt >= 0;
        disconnectedAt = -1;
        return wasDisconnected;
    }

    public boolean mediaRecoveryDue(long now) {
        return disconnectedAt >= 0 && now - disconnectedAt >= MEDIA_GRACE_MS;
    }

    public static boolean authorityTooOld(long sentAt, long now) {
        return now - sentAt >= AUTHORITY_AGE_MS;
    }

    public boolean authorityStale(long now) { return authorityTooOld(authoritySentAt, now); }

    public boolean leaseElapsed(long now) { return now - authoritySentAt >= CONNECTION_LEASE_MS; }

    public boolean watchGraceElapsed(long now, long watchGraceMs) {
        return now - authoritySentAt >= CONNECTION_LEASE_MS + watchGraceMs;
    }

    public boolean mayHeartbeat(long now) { return now >= retryNotBefore; }

    public HeartbeatFailure retryableHeartbeatFailed(long now, long watchGraceMs) {
        long delay = 500L << Math.min(heartbeatFailures, 2);
        heartbeatFailures = Math.min(heartbeatFailures + 1, 2);
        retryNotBefore = now + delay;
        if (watchGraceElapsed(now, watchGraceMs)) return HeartbeatFailure.RECOVER;
        if (leaseElapsed(now)) return HeartbeatFailure.RESUME_AUTHORITY;
        return authorityStale(now) ? HeartbeatFailure.RETRY_WITHOUT_AUTHORITY : HeartbeatFailure.RETRY_WITH_AUTHORITY;
    }

    public static boolean transientHeartbeat(int status, String code) {
        if ("INVALID_PROTOCOL_RESPONSE".equals(code)) return false;
        return status == 0 || status == 408 || status == 429 ||
                (status >= 500 && status < 600);
    }
}

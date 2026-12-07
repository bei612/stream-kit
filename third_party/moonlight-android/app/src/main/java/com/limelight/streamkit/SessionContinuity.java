package com.limelight.streamkit;

/** Monotonic deadlines for the currently admitted transport. Only server replies renew authority. */
public final class SessionContinuity {
    private static final long AUTHORITY_AGE_MS = 12000;
    private static final long MEDIA_GRACE_MS = 5000;
    private long authoritySentAt;
    private long disconnectedAt = -1;
    private int heartbeatFailures;
    private long retryNotBefore;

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

    public void clearMediaGrace() { disconnectedAt = -1; }

    public boolean recoveryDue(long now) {
        return now - authoritySentAt >= AUTHORITY_AGE_MS ||
                (disconnectedAt >= 0 && now - disconnectedAt >= MEDIA_GRACE_MS);
    }

    public boolean mayHeartbeat(long now) { return now >= retryNotBefore; }

    public void retryHeartbeat(long now) {
        long delay = 500L << Math.min(heartbeatFailures, 2);
        heartbeatFailures = Math.min(heartbeatFailures + 1, 2);
        retryNotBefore = now + delay;
    }

    public static boolean transientHeartbeat(int status, String code) {
        if ("INVALID_PROTOCOL_RESPONSE".equals(code)) return false;
        return status == 0 || status == 408 || status == 429 ||
                (status >= 500 && status < 600);
    }
}

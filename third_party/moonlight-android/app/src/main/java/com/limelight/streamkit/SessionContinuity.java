package com.limelight.streamkit;

import java.util.concurrent.atomic.AtomicLong;

/** Monotonic deadlines for the currently admitted transport. Only server replies renew authority. */
public final class SessionContinuity {
    private static final long AUTHORITY_AGE_MS = 12000;
    private static final long CONNECTION_LEASE_MS = 15000;
    private static final long NO_PACKETS_MS = 300;
    private static final long MEDIA_GRACE_MS = 800;
    private static final long RESTART_MS = 800;
    private static final long TOTAL_REPAIR_MS = 1000;
    static final long QUALITY_WARMUP_MS = 10000;
    static final long ATTACH_RETRY_MS = 100;
    private long restartAt = -1;
    static final long NOTICE_MS = 1000;
    static final long HEARTBEAT_MS = 5000;
    private long authoritySentAt;
    private long disconnectedAt = -1;
    private int heartbeatFailures;
    private long retryNotBefore;
    private int rebuilds;
    private long interruptedAt = -1;

    static long backoff(int failures) {
        return 500L << Math.min(failures, 4);
    }

    long rebuildDelay() {
        long delay = rebuilds == 0 ? 0 : backoff(rebuilds - 1);
        rebuilds = Math.min(5, rebuilds + 1);
        return delay;
    }

    void networkAvailable() {
        retryNotBefore = 0;
        heartbeatFailures = rebuilds = 0;
    }

    void interrupted(long now) {
        if (interruptedAt < 0) interruptedAt = now;
    }

    boolean showNotice(long now) {
        return interruptedAt >= 0 && now - interruptedAt >= NOTICE_MS;
    }

    void restored() {
        interruptedAt = -1;
        rebuilds = 0;
    }

    long nextPulse(long now, boolean pending, long heartbeatAt) {
        long delay = 500;
        long safety = authoritySentAt + AUTHORITY_AGE_MS - now;
        if (safety > 0) delay = Math.min(delay, safety);
        long retry = Math.max(heartbeatAt, retryNotBefore) - now;
        return !pending && retry > 0 ? Math.min(delay, retry) : delay;
    }

    long probeDelay(long now) {
        return disconnectedAt < 0 ? Long.MAX_VALUE : Math.max(0, disconnectedAt + MEDIA_GRACE_MS - now);
    }

    enum Repair { OBSERVE, RESTART_ICE, REBUILD }

    // An ICE restart spends the remaining budget, never a second full grace period.
    Repair repair(long now, boolean traffic, boolean canRestart) {
        if (disconnectedAt < 0 || repairDelay(now, traffic) > 0) return Repair.OBSERVE;
        if (!traffic && canRestart && restartAt < 0 && now - disconnectedAt < TOTAL_REPAIR_MS) {
            restartAt = now;
            return Repair.RESTART_ICE;
        }
        return Repair.REBUILD;
    }

    boolean restarting() { return restartAt >= 0; }

    long repairDelay(long now, boolean traffic) {
        if (disconnectedAt < 0) return Long.MAX_VALUE;
        long deadline = restarting() ? Math.min(restartAt + RESTART_MS, disconnectedAt + TOTAL_REPAIR_MS)
                : disconnectedAt + (traffic ? MEDIA_GRACE_MS : NO_PACKETS_MS);
        return Math.max(0, deadline - now);
    }

    boolean freshFrame(VideoPresentation playback) {
        return disconnectedAt >= 0 && playback.lastPresentedAt.get() > disconnectedAt;
    }

    public enum HeartbeatFailure { RETRY_WITH_AUTHORITY, RETRY_WITHOUT_AUTHORITY, RESUME_AUTHORITY, RECOVER }
    public enum VideoAction { NONE, REQUEST_KEY_FRAME, RECONNECT }

    /** One peer owns this clock. The renderer records actual EGL buffer swaps. */
    public static final class VideoPresentation {
        private static final long FIRST_FRAME_MS = 10000;
        private static final long STALL_MS = 1500;
        private static final long RECOVERY_MS = 1000;
        private final AtomicLong lastPresentedAt = new AtomicLong(-1);
        private final AtomicLong frames = new AtomicLong();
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
            frames.incrementAndGet();
        }

        long frameCount() { return frames.get(); }

        long sinceLastFrame(long now) {
            long last = lastPresentedAt.get();
            return last < 0 ? -1 : Math.max(0, now - last);
        }

        boolean hasPresented() {
            return connectedAt >= 0 && lastPresentedAt.get() >= connectedAt;
        }

        long nextCheck(long now) {
            if (connectedAt < 0) return Long.MAX_VALUE;
            long last = lastPresentedAt.get();
            long deadline = requestedAt >= 0 ? requestedAt + RECOVERY_MS
                    : last >= connectedAt ? last + STALL_MS : connectedAt + FIRST_FRAME_MS;
            return Math.max(0, deadline - now);
        }

        VideoAction check(long now) {
            if (connectedAt < 0) return VideoAction.NONE;
            long lastFrame = lastPresentedAt.get();
            if (lastFrame > requestedAt && lastFrame >= connectedAt)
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
        disconnectedAt = restartAt = -1;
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
        long delay = backoff(heartbeatFailures);
        heartbeatFailures = Math.min(heartbeatFailures + 1, 4);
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

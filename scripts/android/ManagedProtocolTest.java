import com.limelight.streamkit.AuthorityState;
import com.limelight.streamkit.ConnectionAuthority;
import com.limelight.streamkit.ConnectionAuthority.Role;
import com.limelight.streamkit.WatchLink;
import com.limelight.streamkit.SessionContinuity;
import com.limelight.streamkit.SessionContinuity.HeartbeatFailure;

public final class ManagedProtocolTest {
    private static final String KEY = "A".repeat(43);
    private static int checks;

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
        checks++;
    }

    private static void rejects(Runnable action, String message) {
        try { action.run(); } catch (IllegalArgumentException expected) {
            check(!expected.toString().contains(KEY), "Error leaked capability");
            return;
        }
        throw new AssertionError(message);
    }

    private static ConnectionAuthority authority(long revision, long epoch, Role role) {
        return new ConnectionAuthority("session-1", "connection-1", "private-token",
                revision, epoch, role, true);
    }

    public static void main(String[] args) {
        SessionContinuity continuity = new SessionContinuity();
        continuity.confirmed(1000);
        check(continuity.disconnected(2000), "First disconnected starts grace");
        check(!continuity.disconnected(4500), "Repeated disconnection cannot renew grace");
        continuity.confirmed(5000);
        check(!continuity.mediaRecoveryDue(6999) && continuity.mediaRecoveryDue(7000),
                "Heartbeats cannot prolong media grace");
        continuity.clearMediaGrace();
        check(!continuity.mediaRecoveryDue(7000), "Recovered peer can keep its lease");
        long now = 8000;
        for (long delay : new long[]{500, 1000, 2000, 2000}) {
            check(continuity.retryableHeartbeatFailed(now, 0) == HeartbeatFailure.RETRY_WITH_AUTHORITY,
                    "A retry within the freshness window did not preserve authority");
            check(!continuity.mayHeartbeat(now + delay - 1) && continuity.mayHeartbeat(now + delay),
                    "Bounded retries even if device state requests an immediate heartbeat");
            now += delay;
        }
        check(continuity.disconnected(16000) && continuity.authorityStale(17000) && !continuity.mediaRecoveryDue(17000),
                "Disconnection cannot extend the last acknowledged lease");
        continuity.confirmed(17000);
        check(continuity.retryableHeartbeatFailed(17000, 0) == HeartbeatFailure.RETRY_WITH_AUTHORITY,
                "The newly confirmed grant was not preserved");
        check(continuity.mayHeartbeat(17500), "Confirmed snapshot resets retry delay");
        for (int status : new int[]{0, 408, 429, 500, 502, 503, 504})
            check(SessionContinuity.transientHeartbeat(status, "UPSTREAM"), "Transient heartbeat status " + status);
        for (int status : new int[]{401, 403, 410})
            check(!SessionContinuity.transientHeartbeat(status, "DENIED"), "Explicit denial");
        check(!SessionContinuity.transientHeartbeat(502, "INVALID_PROTOCOL_RESPONSE"), "Malformed response");
        WatchLink link = WatchLink.parse("https://192.168.3.66:9000/watch#key=" + KEY, false);
        check(link.admissionEndpoint().toString().equals("https://192.168.3.66:9000/api/v1/watch/open"),
                "Capability must not enter request URL");
        check(!link.toString().contains(KEY), "Diagnostic leaked capability");
        check(link.admissionAuthorization().equals("Bearer " + KEY), "Missing admission credential");
        WatchLink moved = link.withOrigin("https://192.168.8.88:9000/", false);
        check(moved.origin().toString().equals("https://192.168.8.88:9000"), "Address configuration not applied");
        check(moved.admissionAuthorization().equals(link.admissionAuthorization()), "Address update changed application capability");
        check(!moved.toString().contains(KEY), "Changed-address diagnostic leaked capability");
        check(link.origin().toString().equals("https://192.168.3.66:9000"), "Address edit mutated previous value");
        check(link.withOrigin("https://[2001:db8::2]:9443", false).origin().getPort() == 9443, "IPv6 address configuration failed");
        for (String invalid : new String[]{"http://192.168.8.88:9000", "https://user:secret@host", "https://host/watch", "https://host?key="+KEY, "https://host#key="+KEY, "https://host:65536", "https://host:0", "file://host"})
            rejects(() -> link.withOrigin(invalid, false), "Unsafe address configuration");
        rejects(() -> WatchLink.parse("http://192.168.3.66/watch#key=" + KEY, false), "Production HTTP");
        check(WatchLink.parse("http://10.0.2.2:9000/watch#key=" + KEY, true).origin().getPort() == 9000,
                "Explicit development HTTP unavailable");
        rejects(() -> WatchLink.parse("https://admin:secret@host/watch#key=" + KEY, false), "User info");
        rejects(() -> WatchLink.parse("https://host/watch?key=" + KEY + "#key=" + KEY, false), "Query secret");
        rejects(() -> WatchLink.parse("https://host/watch#key=" + KEY + "&key=" + KEY, false), "Duplicate key");
        rejects(() -> WatchLink.parse("https://host:65536/watch#key=" + KEY, false), "Invalid port");
        rejects(() -> WatchLink.parse("https://host/%77atch#key=" + KEY, false), "Ambiguous path");
        rejects(() -> WatchLink.parse("https://bad host/watch#key=" + KEY, false), "Invalid URI");
        rejects(() -> new ConnectionAuthority("s", "c", "token", -1, 0, Role.VIEWER, true), "Negative version");
        check(!authority(1, 0, Role.VIEWER).toString().contains("private-token"), "Token leaked");

        AuthorityState state = new AuthorityState();
        long run = state.begin();
        state.setForeground(true);
        state.apply(run, authority(1, 0, Role.VIEWER));
        state.setTransportReady(run, true);
        check(!state.canSendInput() && !state.requestMicrophone(true), "Viewer gained input/microphone");
        state.apply(run, authority(2, 1, Role.CONTROLLER));
        check(state.canSendInput() && !state.canSendMicrophone(), "Grant auto-started microphone");
        check(!state.requestMicrophone(false), "Android permission denial ignored");
        check(state.requestMicrophone(true) && state.canSendMicrophone(), "Authorized capture denied");
        check(!state.apply(run, authority(1, 0, Role.VIEWER)) && state.canSendMicrophone(), "Stale snapshot won");
        state.apply(run, authority(3, 2, Role.VIEWER));
        check(!state.canSendInput() && !state.canSendMicrophone(), "Revocation did not close authority");
        state.apply(run, authority(4, 3, Role.CONTROLLER));
        check(!state.canSendMicrophone(), "New epoch inherited consent");
        check(state.requestMicrophone(true), "Explicit consent after grant failed");
        state.setForeground(false);
        state.setForeground(true);
        state.setTransportReady(run, true);
        check(!state.apply(run, authority(5, 3, Role.CONTROLLER)) && !state.canSendInput(),
                "Pre-background callback resurrected authority");
        run = state.generation();
        state.setTransportReady(run, true);
        check(!state.canSendInput(), "Transport alone restored expired authority");
        state.apply(run, authority(5, 3, Role.CONTROLLER));
        check(state.canSendInput() && !state.canSendMicrophone(), "Foreground recovery consent");
        state.requestMicrophone(true);
        long beforeDisconnect = run;
        state.suspend();
        state.setTransportReady(beforeDisconnect, true);
        check(!state.apply(beforeDisconnect, authority(6, 3, Role.CONTROLLER)) && !state.canSendMicrophone(),
                "Pre-disconnect callback resurrected microphone");
        run = state.generation();
        state.apply(run, authority(6, 3, Role.CONTROLLER));
        state.setTransportReady(run, true);
        final long currentRun = run;
        rejects(() -> state.apply(currentRun, authority(7, 2, Role.CONTROLLER)), "Epoch regression");
        check(!state.canSendInput(), "Invalid authority failed open");
        run = state.generation();
        state.apply(run, authority(8, 4, Role.CONTROLLER));
        state.setTransportReady(run, true);
        state.stop();
        check(!state.apply(run, authority(9, 4, Role.CONTROLLER)) && state.snapshot() == null,
                "Late response revived stopped session");
        recoveredTransportAndDelayedAuthority();
        permissionResultRaces();
        refreshPausesControlWithoutLosingTransport();
        failedHeartbeatPreservesOnlyFreshAuthority();
        expiredControlRetainsNegotiatedViewingLease();
        System.out.println("Android managed protocol: " + checks + " checks passed");
    }

    private static void failedHeartbeatPreservesOnlyFreshAuthority() {
        SessionContinuity timers = new SessionContinuity();
        AuthorityState state = new AuthorityState();
        state.setForeground(true);
        long generation = state.generation();
        state.apply(generation, authority(1, 1, Role.CONTROLLER));
        state.setTransportReady(generation, true);
        check(state.requestMicrophone(true), "Initial microphone consent failed");
        timers.confirmed(1000);

        check(timers.retryableHeartbeatFailed(12999, 0) == HeartbeatFailure.RETRY_WITH_AUTHORITY,
                "A transient HTTP failure cancelled a fresh controller's grant");
        check(state.canSendInput() && state.canSendMicrophone(), "Fresh controller lost input or microphone");
        check(timers.retryableHeartbeatFailed(13000, 0) == HeartbeatFailure.RETRY_WITHOUT_AUTHORITY,
                "Twelve-second freshness deadline allowed more input");
        check(state.expireAuthority() && !state.canSendInput() && !state.canSendMicrophone(),
                "Stale authority must stop input and hardware capture while retaining the transport");
        check(!timers.mediaRecoveryDue(13000) && timers.retryableHeartbeatFailed(15999, 0) == HeartbeatFailure.RETRY_WITHOUT_AUTHORITY,
                "Stale authority alone forced replacement of the media peer before the lease deadline");
        check(timers.retryableHeartbeatFailed(16000, 0) == HeartbeatFailure.RECOVER,
                "An elapsed connection lease did not require recovery");

        // A real disconnect independently pauses input and microphone, even
        // when the latest HTTP authorization can otherwise still be used.
        state.apply(generation, authority(2, 1, Role.CONTROLLER));
        timers.confirmed(17000);
        check(state.canSendInput() && state.canSendMicrophone(), "Fresh reply failed to restore the existing grant");
        state.pauseTransport();
        check(timers.retryableHeartbeatFailed(18000, 0) == HeartbeatFailure.RETRY_WITH_AUTHORITY &&
                !state.canSendInput() && !state.canSendMicrophone(), "A fresh grant overrode a real media disconnect");
    }

    private static void expiredControlRetainsNegotiatedViewingLease() {
        var timers = new SessionContinuity();
        var state = new AuthorityState();
        var first = new ConnectionAuthority("session-1", "connection-1", "private-token", 1, 1,
                Role.CONTROLLER, true, true, true, true, true, 30000);
        state.setForeground(true);
        long generation = state.generation();
        state.apply(generation, first);
        state.setTransportReady(generation, true);
        check(state.requestMicrophone(true), "No initial microphone consent");
        timers.confirmed(1000);
        check(timers.retryableHeartbeatFailed(13000, first.watchGraceMs) == HeartbeatFailure.RETRY_WITHOUT_AUTHORITY,
                "Control freshness must still end at twelve seconds");
        check(state.expireAuthority() && state.isAwaitingController() && !state.canSendInput() && !state.canSendMicrophone(),
                "Viewing grace extended input or microphone authority");
        check(timers.retryableHeartbeatFailed(16000, first.watchGraceMs) == HeartbeatFailure.RESUME_AUTHORITY,
                "Expired control forced replacement of an admitted media peer");
        check(!timers.mediaRecoveryDue(16000) && !timers.watchGraceElapsed(45999, first.watchGraceMs),
                "Media or viewing grace expired early");
        check(timers.retryableHeartbeatFailed(46000, first.watchGraceMs) == HeartbeatFailure.RECOVER,
                "Expired viewing lease did not require new media admission");
        state.apply(generation, authority(2, 2, Role.CONTROLLER));
        check(state.canSendInput() && !state.canSendMicrophone() && !state.microphoneRequested(),
                "A distinct controller epoch inherited microphone consent");
        state.pauseTransport();
        check(state.isAwaitingController() && !state.isAwaitingRefresh() && !state.canSendInput(),
                "A recovering transport was presented as explicit revocation");
        check(timers.disconnected(50000) && timers.mediaRecoveryDue(55000),
                "Viewing grace must not replace RTC failure detection");
        rejects(() -> new ConnectionAuthority("session-1", "connection-1", "private-token", 1, 1,
                Role.CONTROLLER, true, true, true, true, true, 30001), "Invalid viewing grace");
    }

    private static void recoveredTransportAndDelayedAuthority() {
        SessionContinuity timers = new SessionContinuity();
        AuthorityState state = new AuthorityState();
        state.setForeground(true);
        long run = state.generation();
        timers.confirmed(1000);
        state.apply(run, authority(1, 1, Role.CONTROLLER));
        state.setTransportReady(run, true);
        check(state.requestMicrophone(true), "Initial consent failed");
        timers.disconnected(2000);
        state.pauseTransport();
        check(timers.mediaRecoveryDue(7010), "A still-disconnected peer must be repaired");
        timers.clearMediaGrace(); // A real RTC CONNECTED callback beat the scheduled recovery tick.
        state.setTransportReady(state.generation(), true);
        check(!timers.mediaRecoveryDue(7010) && !state.canSendInput(), "Connected media must await authority without rebuilding");
        long pending = state.generation();
        state.apply(pending, authority(2, 1, Role.CONTROLLER));
        timers.confirmed(7200);
        check(timers.authorityStale(19200) && !timers.mediaRecoveryDue(19200)
                && !timers.leaseElapsed(19200), "Expired local authority must retain the connected peer");
        check(state.expireAuthority() && !state.expireAuthority(), "Expiry is idempotent across timer ticks");
        check(!state.canSendInput() && !state.canSendMicrophone(), "Expired authority did not stop input and capture");
        check(!SessionContinuity.authorityTooOld(18100, 19300) && state.apply(pending, authority(3, 2, Role.VIEWER)),
                "Fresh in-flight server reply must be applied after the previous snapshot expired");
        timers.confirmed(18100);
        check(!state.canSendInput() && !state.canSendMicrophone(), "Viewer reply must not restore prior control or consent");
        check(SessionContinuity.authorityTooOld(18100, 30100) && !timers.leaseElapsed(33099)
                && timers.leaseElapsed(33100), "Stale replies and failed renewals have distinct deadlines");
    }

    private static void refreshPausesControlWithoutLosingTransport() {
        AuthorityState state = new AuthorityState();
        long generation = state.begin();
        state.setForeground(true);
        state.apply(generation, authority(1, 1, Role.CONTROLLER));
        state.setTransportReady(generation, true);
        check(state.requestMicrophone(true), "Initial microphone consent failed");
        AuthorityState.MicrophoneRequest pending = state.beginMicrophoneRequest();

        state.pauseForAuthorityRefresh();
        check(state.isAwaitingRefresh() && !state.canSendInput() && !state.canSendMicrophone(),
                "Control or microphone was usable while authority was unconfirmed");
        check(!state.apply(generation, authority(2, 1, Role.CONTROLLER)), "Old response restored control");
        check(!state.completeMicrophoneRequest(pending, true), "Old permission result enabled capture");
        state.apply(state.generation(), authority(3, 1, Role.CONTROLLER));
        check(!state.isAwaitingRefresh() && state.canSendInput() && state.canSendMicrophone(),
                "Same confirmed grant failed to restore an explicitly enabled microphone");
        state.setMicrophoneFocus(false);
        check(state.canSendInput() && !state.canSendMicrophone() && state.microphoneRequested(),
                "Focus loss continued capture or lost allowed intent");
        state.setMicrophoneFocus(true);
        check(state.canSendMicrophone(), "Same foreground connection failed to resume on focus gain");
        state.pauseTransport();
        check(!state.canSendMicrophone(), "Interrupted transport kept the microphone");
        state.setTransportReady(state.generation(), true);
        check(!state.canSendMicrophone(), "Reconnected transport used an unconfirmed grant");
        state.apply(state.generation(), authority(3, 1, Role.CONTROLLER));
        check(state.canSendMicrophone(), "Confirmed same-epoch peer did not restore capture");
        state.muteMicrophone();
        state.pauseForAuthorityRefresh();
        state.apply(state.generation(), authority(3, 1, Role.CONTROLLER));
        check(!state.canSendMicrophone(), "Repair reopened a manually muted microphone");
        state.requestMicrophone(true);

        state.pauseForAuthorityRefresh();
        state.apply(state.generation(), authority(4, 2, Role.VIEWER));
        check(!state.isAwaitingRefresh() && !state.canSendInput() && !state.canSendMicrophone(),
                "Refresh ignored a server-side revocation");
    }

    private static void permissionResultRaces() {
        AuthorityState state = new AuthorityState();
        long run = state.begin();
        state.setForeground(true);
        state.apply(run, authority(1, 1, Role.CONTROLLER));
        state.setTransportReady(run, true);
        AuthorityState.MicrophoneRequest pending = state.beginMicrophoneRequest();
        // Ordinary heartbeats must not force the user to repeat the permission gesture.
        state.apply(run, authority(2, 1, Role.CONTROLLER));
        check(state.completeMicrophoneRequest(pending, true), "Benign heartbeat invalidated pending permission");
        check(!state.completeMicrophoneRequest(pending, false) && state.canSendMicrophone(), "Repeated permission result mutated consent");
        state.muteMicrophone();
        pending = state.beginMicrophoneRequest();
        state.apply(run, authority(3, 2, Role.VIEWER));
        state.apply(run, authority(4, 3, Role.CONTROLLER));
        check(!state.completeMicrophoneRequest(pending, true) && !state.canSendMicrophone(), "Old permission result enabled new controller epoch");
        pending = state.beginMicrophoneRequest();
        state.apply(run, new ConnectionAuthority("session-1", "connection-1", "private-token", 5, 3, Role.CONTROLLER, false));
        state.apply(run, authority(6, 3, Role.CONTROLLER));
        check(!state.completeMicrophoneRequest(pending, true) && !state.canSendMicrophone(), "Policy disable/enable resurrected pending consent");
        pending = state.beginMicrophoneRequest();
        state.muteMicrophone();
        check(!state.completeMicrophoneRequest(pending, true), "Audio-focus loss did not invalidate pending consent");
        pending = state.beginMicrophoneRequest();
        state.stop();
        run = state.generation();
        state.apply(run, authority(7, 4, Role.CONTROLLER));
        state.setTransportReady(run, true);
        check(!state.completeMicrophoneRequest(pending, true) && !state.canSendMicrophone(), "Stopped session's permission enabled reconnected microphone");
        pending = state.beginMicrophoneRequest();
        check(state.completeMicrophoneRequest(pending, true), "New explicit permission denied");
        AuthorityState other = new AuthorityState();
        long otherRun = other.begin();
        other.setForeground(true);
        other.apply(otherRun, authority(7, 4, Role.CONTROLLER));
        other.setTransportReady(otherRun, true);
        check(!other.completeMicrophoneRequest(pending, true), "Permission request crossed session owner");
    }
}

package com.limelight.streamkit;

import com.limelight.streamkit.AuthorityState.RemoteStopAccess;
import com.limelight.streamkit.ConnectionAuthority.Role;
import java.util.ArrayList;
import java.util.List;

public final class RemoteStopLifecycleTest {
    public static void main(String[] args) {
        checkConfirmedStop();
        AuthorityState state = new AuthorityState();
        state.setForeground(true);
        long generation = state.generation();
        state.apply(generation, snapshot(1, Role.CONTROLLER));
        state.setTransportReady(generation, true);
        assert state.remoteStopAccess() == RemoteStopAccess.AVAILABLE;
        state.pauseForAuthorityRefresh();
        assert state.remoteStopAccess() == RemoteStopAccess.VERIFYING;
        state.apply(state.generation(), snapshot(2, Role.CONTROLLER));
        assert state.remoteStopAccess() == RemoteStopAccess.AVAILABLE;
        state.pauseTransport();
        assert state.remoteStopAccess() == RemoteStopAccess.VERIFYING;
        state.apply(state.generation(), snapshot(3, Role.VIEWER));
        state.setTransportReady(state.generation(), true);
        assert state.remoteStopAccess() == RemoteStopAccess.UNAVAILABLE;

        for (boolean accepted : new boolean[]{true, false}) {
            ConnectionLifetime old = new ConnectionLifetime();
            ConnectionLifetime next = new ConnectionLifetime();
            assert old.mayResumeOnForeground();
            assert old.mayStartNewSession();
            assert old.beginRemoteStop();
            assert !old.beginRemoteStop();
            assert !old.mayResumeOnForeground();
            assert !old.mayStartNewSession();
            List<String> cleanup = new ArrayList<>();
            old.cleanup(() -> cleanup.add("media"));
            old.cleanup(() -> cleanup.add("connection"));
            assert cleanup.isEmpty();
            assert next.mayResumeOnForeground();
            old.finishRemoteStop(accepted);
            assert !old.isStoppingRemotely() && old.terminated == accepted;
            assert old.mayStartNewSession();
            assert old.mayResumeOnForeground() == !accepted;
            assert cleanup.equals(accepted ? List.of() : List.of("media", "connection"));
            assert !next.terminated;
        }
        ConnectionLifetime revoked = new ConnectionLifetime();
        assert revoked.beginRemoteStop();
        revoked.cleanup(() -> { throw new AssertionError("terminal connection cleanup"); });
        revoked.terminated = true;
        revoked.finishRemoteStop(false);
        assert !revoked.mayResumeOnForeground();
        System.out.println("Android remote stop lifecycle and authority transitions passed");
    }

    private static void checkConfirmedStop() {
        AuthorityState state = new AuthorityState();
        state.setForeground(true);
        ConnectionAuthority initial = snapshot(1, Role.CONTROLLER);
        state.apply(state.generation(), initial);
        state.setTransportReady(state.generation(), true);
        assert state.confirmedRemoteStop(initial) == initial;

        // A periodic refresh can rotate credentials without changing who controls the stream.
        ConnectionAuthority refreshed = new ConnectionAuthority("session", "connection", "renewed",
                2, 1, Role.CONTROLLER, false, true, false, false, true);
        state.apply(state.generation(), refreshed);
        assert state.confirmedRemoteStop(initial) == refreshed;
        assert state.confirmedRemoteStop(null) == null;
        for (String[] ids : new String[][]{{"other", "connection"}, {"session", "other"}}) {
            ConnectionAuthority unrelated = new ConnectionAuthority(ids[0], ids[1], "credential",
                    1, 1, Role.CONTROLLER, false, true, false, false, true);
            assert state.confirmedRemoteStop(unrelated) == null;
        }

        // Only the original submission may use the snapshot captured before our own pause.
        ConnectionLifetime lifetime = new ConnectionLifetime();
        ConnectionAuthority request = state.confirmedRemoteStop(initial);
        assert lifetime.beginRemoteStop();
        state.pauseTransport();
        state.muteMicrophone();
        assert state.confirmedRemoteStop(initial) == null;
        assert request == refreshed && lifetime.isStoppingRemotely();
        assert !lifetime.beginRemoteStop();
        lifetime.finishRemoteStop(false);

        // Even a controller re-grant to the same device invalidates the original prompt.
        ConnectionAuthority regranted = snapshot(3, Role.CONTROLLER);
        state.apply(state.generation(), regranted);
        state.setTransportReady(state.generation(), true);
        assert state.confirmedRemoteStop(initial) == null;
        assert state.confirmedRemoteStop(regranted) == regranted;
        state.apply(state.generation(), snapshot(4, Role.VIEWER));
        assert state.confirmedRemoteStop(regranted) == null;
    }

    private static ConnectionAuthority snapshot(long revision, Role role) {
        return new ConnectionAuthority("session", "connection", "credential", revision, revision, role,
                false, role == Role.CONTROLLER, false, false, true);
    }
}

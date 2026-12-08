package com.limelight.streamkit;

import com.limelight.streamkit.AuthorityState.RemoteStopAccess;
import com.limelight.streamkit.ConnectionAuthority.Role;
import java.util.ArrayList;
import java.util.List;

public final class RemoteStopLifecycleTest {
    public static void main(String[] args) {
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

    private static ConnectionAuthority snapshot(long revision, Role role) {
        return new ConnectionAuthority("session", "connection", "credential", revision, revision, role,
                false, role == Role.CONTROLLER, false, false, true);
    }
}

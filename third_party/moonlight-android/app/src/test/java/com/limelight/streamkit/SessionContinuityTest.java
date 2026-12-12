package com.limelight.streamkit;

import static com.limelight.streamkit.SessionContinuity.VideoAction.NONE;
import static com.limelight.streamkit.SessionContinuity.VideoAction.RECONNECT;
import static com.limelight.streamkit.SessionContinuity.VideoAction.REQUEST_KEY_FRAME;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class SessionContinuityTest {
    @Test
    public void connectedPeerGetsOneChanceToProduceItsFirstFrameBeforeReconnect() {
        SessionContinuity.VideoPresentation video = new SessionContinuity.VideoPresentation();
        video.connected(1000);

        assertEquals(NONE, video.check(10999));
        assertEquals(REQUEST_KEY_FRAME, video.check(11000));
        assertEquals(NONE, video.check(11999));
        assertEquals(RECONNECT, video.check(12000));
        assertFalse(video.hasPresented());
    }

    @Test
    public void aPresentedFrameCancelsReconnectAndRestartsStallDetection() {
        SessionContinuity.VideoPresentation video = new SessionContinuity.VideoPresentation();
        video.connected(1000);
        video.presented(2000);

        assertEquals(NONE, video.check(3499));
        assertEquals(REQUEST_KEY_FRAME, video.check(3500));
        video.presented(4000);
        assertEquals(NONE, video.check(5499));
        assertEquals(REQUEST_KEY_FRAME, video.check(5500));
        assertTrue(video.hasPresented());
    }

    @Test
    public void aDisconnectedTransportSuspendsTheWatchdogUntilItReturns() {
        SessionContinuity.VideoPresentation video = new SessionContinuity.VideoPresentation();
        video.connected(1000);
        video.presented(2000);
        assertEquals(REQUEST_KEY_FRAME, video.check(3500));

        video.disconnected();
        assertEquals(NONE, video.check(12000));
        video.connected(14000);
        assertEquals(NONE, video.check(23999));
        assertFalse(video.hasPresented());
        video.presented(24000);
        assertEquals(NONE, video.check(24000));
    }

    @Test
    public void recoveryRequiresNewPresentationAndBackoffIsInterruptible() {
        SessionContinuity state = new SessionContinuity();
        SessionContinuity.VideoPresentation video = new SessionContinuity.VideoPresentation();
        video.connected(0);
        video.presented(100);
        state.interrupted(100);
        state.disconnected(100);
        assertFalse(state.freshFrame(video));
        assertEquals(1, state.probeDelay(899));
        video.presented(899);
        assertTrue(state.freshFrame(video));
        state.interrupted(900);
        assertFalse(state.showNotice(1099));
        assertTrue(state.showNotice(1100));
        for (long delay : new long[]{0, 500, 1000, 2000, 4000, 8000, 8000})
            assertEquals(delay, state.rebuildDelay());
        state.retryableHeartbeatFailed(2000, 30000);
        assertFalse(state.mayHeartbeat(2001));
        state.networkAvailable();
        assertTrue(state.mayHeartbeat(2001));
        assertEquals(0, state.rebuildDelay());
        state.restored();
        assertFalse(state.showNotice(3000));
    }
}

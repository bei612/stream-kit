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
        assertEquals(NONE, video.check(15999));
        assertEquals(RECONNECT, video.check(16000));
        assertFalse(video.hasPresented());
    }

    @Test
    public void aPresentedFrameCancelsReconnectAndRestartsStallDetection() {
        SessionContinuity.VideoPresentation video = new SessionContinuity.VideoPresentation();
        video.connected(1000);
        video.presented(2000);

        assertEquals(NONE, video.check(6999));
        assertEquals(REQUEST_KEY_FRAME, video.check(7000));
        video.presented(9000);
        assertEquals(NONE, video.check(12000));
        assertEquals(REQUEST_KEY_FRAME, video.check(14000));
        assertTrue(video.hasPresented());
    }

    @Test
    public void aDisconnectedTransportSuspendsTheWatchdogUntilItReturns() {
        SessionContinuity.VideoPresentation video = new SessionContinuity.VideoPresentation();
        video.connected(1000);
        video.presented(2000);
        assertEquals(REQUEST_KEY_FRAME, video.check(7000));

        video.disconnected();
        assertEquals(NONE, video.check(12000));
        video.connected(14000);
        assertEquals(NONE, video.check(23999));
        assertFalse(video.hasPresented());
        video.presented(24000);
        assertEquals(NONE, video.check(24000));
    }
}

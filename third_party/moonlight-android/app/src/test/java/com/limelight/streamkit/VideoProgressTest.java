package com.limelight.streamkit;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class VideoProgressTest {
  @Test public void connectedTransportCannotKeepTheFirstFrameDeadlineAlive() {
    VideoProgress progress = new VideoProgress();
    progress.connected(1000);

    assertEquals(1, progress.untilStalled(15999));
    assertEquals(0, progress.untilStalled(16000));
    assertFalse(progress.stable(16000));
  }

  @Test public void decodedFrameProgressRearmsDeadlineButAFrozenFrameDoesNot() {
    VideoProgress progress = new VideoProgress();
    progress.connected(1000);
    assertTrue(progress.frameReceived(3000));
    assertFalse(progress.frameReceived(7000));

    assertEquals(4000, progress.untilStalled(11000));
    assertEquals(0, progress.untilStalled(15000));
    assertFalse(progress.stable(15000));
  }

  @Test public void iceReconnectionGetsNewGraceButCannotReuseOldVideoProgress() {
    VideoProgress progress = new VideoProgress();
    progress.connected(1000);
    progress.frameReceived(2000);
    progress.disconnected();
    assertEquals(Long.MAX_VALUE, progress.untilStalled(11000));

    progress.connected(11000);
    assertEquals(15000, progress.untilStalled(11000));
    assertFalse(progress.stable(11000));
    assertFalse(progress.frameReceived(13000));
    assertEquals(8000, progress.untilStalled(13000));
  }

  @Test public void retryBudgetCanResetOnlyAfterSustainedAndCurrentPlayback() {
    VideoProgress progress = new VideoProgress();
    progress.connected(1000);
    progress.frameReceived(2000);
    for (long now = 6000; now < 32000; now += 4000)
      progress.frameReceived(now);
    assertFalse(progress.stable(31999));
    progress.frameReceived(32000);
    assertTrue(progress.stable(32000));
    assertFalse(progress.stable(40000));
    progress.disconnected();
    assertFalse(progress.stable(40000));
  }
}

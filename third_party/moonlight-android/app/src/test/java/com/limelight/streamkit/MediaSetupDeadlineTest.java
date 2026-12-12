package com.limelight.streamkit;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public final class MediaSetupDeadlineTest {
  @Test public void noNegotiationProgressExpiresAtTheOverallDeadline() {
    MediaSetupDeadline setup = new MediaSetupDeadline();
    setup.start(1000);

    assertEquals(1, setup.remaining(45999));
    assertEquals(0, setup.remaining(46000));
  }

  @Test public void earlyAnswerShortensTheDeadlineForIceAndDtls() {
    MediaSetupDeadline setup = new MediaSetupDeadline();
    setup.start(1000);
    setup.receivedAnswer(5000);

    assertEquals(1, setup.remaining(19999));
    assertEquals(0, setup.remaining(20000));
  }

  @Test public void lateAnswerCannotExtendSetupAndNextAttemptHasOwnBudget() {
    MediaSetupDeadline setup = new MediaSetupDeadline();
    setup.start(1000);
    setup.receivedAnswer(42000);
    assertEquals(4000, setup.remaining(42000));
    assertEquals(0, setup.remaining(46000));

    setup.start(50000);
    assertEquals(45000, setup.remaining(50000));
    setup.receivedAnswer(53000);
    assertEquals(0, setup.remaining(68000));
  }
}

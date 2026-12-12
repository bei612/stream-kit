package com.limelight.streamkit;

/** A hard limit on setup, with a shorter limit once the answer arrives. */
final class MediaSetupDeadline {
  private static final long SETUP_MS = 45000;
  private static final long ANSWER_TO_CONNECTED_MS = 15000;
  private long deadline;

  void start(long now) {
    deadline = now + SETUP_MS;
  }

  void receivedAnswer(long now) {
    deadline = Math.min(deadline, now + ANSWER_TO_CONNECTED_MS);
  }

  long remaining(long now) {
    return Math.max(0, deadline - now);
  }
}

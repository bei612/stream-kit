package com.limelight.streamkit;

import java.util.ArrayList;
import java.util.List;

/** One connection across media repairs. State transitions and cleanup registration use the main looper. */
final class ConnectionLifetime {
  volatile boolean terminated;
  private boolean stopPending;
  private final List<Runnable> deferredCleanup = new ArrayList<>();

  boolean beginRemoteStop() {
    if (!mayResumeOnForeground()) return false;
    stopPending = true;
    return true;
  }

  boolean isStoppingRemotely() {
    return stopPending;
  }

  boolean mayStartNewSession() {
    return !stopPending;
  }

  boolean mayResumeOnForeground() {
    return !terminated && mayStartNewSession();
  }

  void cleanup(Runnable action) {
    if (terminated) return;
    if (stopPending) deferredCleanup.add(action);
    else action.run();
  }

  void finishRemoteStop(boolean accepted) {
    stopPending = false;
    terminated |= accepted;
    if (!terminated) {
      for (Runnable action : deferredCleanup) action.run();
    }
    deferredCleanup.clear();
  }
}

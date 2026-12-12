package com.limelight.streamkit;

import java.util.concurrent.atomic.AtomicLong;

/** Tracks decoded frames independently of ICE and incoming RTP packets. */
final class VideoProgress {
  private static final long WAITING_FOR_FIRST_FRAME_MS = 15000;
  private static final long VIDEO_STALL_MS = 8000;
  private static final long STABLE_PLAYBACK_MS = 30000;

  private final AtomicLong firstFrameAt = new AtomicLong(-1);
  private volatile long lastFrameAt = -1;
  // The connection and deadline are owned by the main looper.
  private long connectedAt = -1;

  boolean frameReceived(long now) {
    lastFrameAt = now;
    return firstFrameAt.compareAndSet(-1, now);
  }

  void connected(long now) {
    connectedAt = now;
  }

  void disconnected() {
    connectedAt = -1;
  }

  long untilStalled(long now) {
    if (connectedAt < 0)
      return Long.MAX_VALUE;
    long last = lastFrameAt;
    return last < connectedAt ? connectedAt + WAITING_FOR_FIRST_FRAME_MS - now
                              : last + VIDEO_STALL_MS - now;
  }

  boolean stable(long now) {
    if (connectedAt < 0)
      return false;
    long first = Math.max(connectedAt, firstFrameAt.get());
    long last = lastFrameAt;
    return last - first >= STABLE_PLAYBACK_MS && now - last < VIDEO_STALL_MS;
  }
}
